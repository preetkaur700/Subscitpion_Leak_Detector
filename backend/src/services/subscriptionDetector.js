// src/services/subscriptionDetector.js
const {
  formatCalendarDate,
  toPaymentTimestamp,
  extractLabeledDates,
} = require("../utils/dateUtils");
const {
  resolveBillingCycle,
  calculateRenewalDate,
} = require("./subscriptionPipelineService");
const {
  resolveCatalogMerchant,
  extractPlanFromEmail,
  extractPaymentMethod,
  classifyMerchantCategory,
  isPaymentProcessorDomain,
  extractSenderDomain,
  getBillingProcessorName,
} = require("../config/merchantCatalog");

// ======================================================
// 1. SAFE EMAIL NORMALIZATION
// ======================================================

/**
 * Safely normalizes email headers & body text for consistent contextual matching
 * across uppercase/lowercase, extra whitespace, HTML tables, and malformed inputs.
 */
function normalizeEmailContent(email = {}) {
  const safeStr = (val) => {
    if (val === null || val === undefined) return "";
    return String(val)
      .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, "")
      .replace(/\u00A0/g, " ")
      .replace(/\r\n?/g, "\n");
  };

  const from = safeStr(email.from).trim();
  const subject = safeStr(email.subject).trim();
  const snippet = safeStr(email.snippet).trim();
  const body = safeStr(email.body).trim();

  // Preserve line boundaries while collapsing horizontal whitespace
  const rawCombined = [subject, snippet, body]
    .filter(Boolean)
    .join("\n")
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/\n{2,}/g, "\n")
    .trim();

  const lines = rawCombined
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);

  // Strip common marketing/notification footers before checking recurring signals
  const transactionalLines = lines.filter(
    (line) =>
      !/\b(unsubscribe|manage\s+(?:your\s+)?email\s+preferences|update\s+(?:your\s+)?notification\s+preferences|receiving\s+this\s+email\s+because|opt\s+out\s+of\s+(?:future\s+)?emails?)\b/i.test(
        line
      )
  );
  const transactionalText = transactionalLines.join("\n").toLowerCase();

  const collapsedText = `${from} ${subject} ${snippet} ${body}`
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

  return {
    from,
    subject,
    snippet,
    body,
    rawCombined,
    lines,
    transactionalText,
    collapsedText,
  };
}

function getEmailText(email) {
  return normalizeEmailContent(email).collapsedText;
}

// ======================================================
// 2. IGNORE CLEARLY NON-FINANCIAL / SPAM / AUTH EMAILS
// ======================================================

function isNonSubscriptionEmail(email) {
  const text = getEmailText(email);

  const authKeywords = [
    "otp",
    "one-time password",
    "verification code",
    "sign-in alert",
    "login alert",
    "new device logged in",
    "password reset",
    "reset your password",
    "security code",
    "verify your email",
  ];
  if (authKeywords.some((keyword) => text.includes(keyword))) {
    return true;
  }

  const isInvoiceOrReceipt =
    /\b(paid\s+successfully|payment\s+successful|tax\s+invoice|payment\s+receipt|receipt\s+(?:for|from)|your\s+receipt|invoice\s+(?:from|paid)|order\s+confirmation|payment\s+status\s*[:=\-]?\s*(?:paid|completed|successful))\b/i.test(
      text
    );
  if (!isInvoiceOrReceipt) {
    const junkKeywords = [
      "job alert",
      "hiring alert",
      "hackathon",
      "quiz",
      "webinar invitation",
      "career opportunity",
      "assessment invite",
      "daily digest",
      "weekly digest",
      "newsletter",
      "release notes",
      "what's new",
      "magic link",
      "sign-in link",
      "login link",
      "one-time passcode",
      "2fa code",
      "limited time offer",
      "apply coupon",
      "promo code",
      "subscription promo",
      "special offer",
      "claim your offer",
      "flash sale",
    ];
    if (junkKeywords.some((keyword) => text.includes(keyword))) {
      return true;
    }
  }

  return false;
}

// ======================================================
// 3. MERCHANT, SERVICE & PLAN EXTRACTION (MERCHANT-INDEPENDENT)
// ======================================================

const GENERIC_OR_GATEWAY_NAMES = new Set([
  "payments",
  "payment",
  "no-reply",
  "noreply",
  "no reply",
  "support",
  "notifications",
  "notification",
  "billing",
  "receipts",
  "receipt",
  "invoice",
  "invoices",
  "alerts",
  "alert",
  "orders",
  "order",
  "info",
  "hello",
  "team",
  "accounts",
  "account",
  "mailer",
  "auto-confirm",
  "razorpay",
  "stripe",
  "paddle",
  "lemon squeezy",
  "lemonsqueezy",
  "gumroad",
  "chargebee",
  "recurly",
  "fastspring",
  "payu",
  "paytm",
  "phonepe",
  "cashfree",
  "billdesk",
  "ccavenue",
  "paypal",
  "google pay",
  "google play",
  "app store",
  "hdfc bank",
  "hdfc",
  "icici bank",
  "icici",
  "sbi",
  "state bank of india",
  "axis bank",
  "axis",
  "citibank",
  "kotak mahindra",
  "kotak",
  "indusind",
  "unknown",
]);

function disambiguateKnownBrand(text, from = "") {
  const catalogMatch = resolveCatalogMerchant({ from, subject: text, body: "", text });
  if (catalogMatch && catalogMatch.entry && catalogMatch.serviceName) {
    return catalogMatch.serviceName;
  }

  const lowerFrom = from.toLowerCase();
  const lowerText = text.toLowerCase();

  if (lowerFrom.includes("apple.com") || lowerText.includes("apple services") || lowerText.includes("app store")) {
    if (
      /\b(apple\s+music|icloud\+?|apple\s+one|apple\s+tv\+?|apple\s+arcade|apple\s+fitness\+?)\b/i.test(
        lowerText
      )
    ) {
      return "Apple Subscription";
    }
    if (/\bapp\s+store\b/i.test(lowerText)) {
      return "App Store";
    }
    return "Apple";
  }

  return null;
}

function cleanCandidateMerchant(raw) {
  if (!raw) return null;
  let cleaned = String(raw)
    .replace(/[\r\n]+.*$/s, "")
    .replace(/\s+(?:plan|amount|total|date|status|billing|payment|invoice|receipt)\s*:.*$/i, "")
    .replace(/[.,;:\-–—]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned || cleaned.length < 2 || cleaned.length > 60) return null;
  if (GENERIC_OR_GATEWAY_NAMES.has(cleaned.toLowerCase())) return null;
  if (/^(total|amount|subtotal|tax|date|status|receipt|invoice|payment|order|plan|currency|inr|usd|eur|gbp)$/i.test(cleaned)) {
    return null;
  }
  return cleaned;
}

function extractExplicitMerchantLabel(email = {}) {
  const norm = normalizeEmailContent(email);
  for (const line of norm.lines) {
    const labelMatch = line.match(
      /^(?:merchant(?:\s+name)?|service(?:\s+name)?|vendor|provider|company|billed\s+by|payee|subscription\s+for)\s*[:=\-]\s*(.+)$/i
    );
    if (labelMatch && labelMatch[1]) {
      const candidate = cleanCandidateMerchant(labelMatch[1]);
      if (candidate) return candidate;
    }
  }
  return null;
}

/**
 * Extracts merchant/service name from headers, structured fields, body, subject, or domain.
 * Works dynamically for ANY existing or future merchant without requiring hardcoded brand rules.
 */
function extractMerchant(email = {}) {
  const norm = normalizeEmailContent(email);
  const { from, subject, body } = norm;

  // 1. Structured body field labels (e.g. "Merchant: Linear", "Service: Vercel Pro", "Billed by: Figma")
  const explicitLabel = extractExplicitMerchantLabel(email);
  if (explicitLabel) return explicitLabel;

  // 1b. Subject receipt/invoice processor wrappers (e.g. "Your receipt from Anthropic, PBC")
  const wrapperSubjectPatterns = [
    /(?:your\s+)?(?:receipt|invoice|payment(?:\s+receipt)?)\s+(?:for|from)\s+([A-Za-z0-9][A-Za-z0-9\s&.,'+-]{1,50}?)(?:\s*(?:via\s+(?:Stripe|Paddle|Lemon\s*Squeezy|Razorpay)|#\d+|\[|$))/i,
    /^([A-Za-z0-9][A-Za-z0-9\s&.,'+-]{1,40}?)\s+(?:sent\s+you\s+a\s+receipt|invoice\s+#?\d+|subscription\s+receipt)/i,
  ];
  for (const pat of wrapperSubjectPatterns) {
    const match = subject.match(pat);
    if (match && match[1]) {
      const candidate = cleanCandidateMerchant(match[1]);
      if (candidate && !/^(new|recent|online|latest|first|monthly|yearly|annual|subscription|your|the)$/i.test(candidate)) {
        return candidate;
      }
    }
  }

  // 2. "From" header display name (filtering generic/gateway senders)
  const nameMatch = from.match(/^"?([^"<]+)"?\s*<[^>]+>$/);
  if (nameMatch) {
    const candidate = cleanCandidateMerchant(nameMatch[1]);
    if (candidate) return candidate;
  }

  // 3. Payment gateway phrasing in body ("Paid to ...", "Receipt from ...")
  const paidToPatterns = [
    /(?:paid\s+to|payment\s+to|receipt\s+from|invoice\s+from|billed\s+by|subscribed\s+to)\s+([A-Za-z0-9][A-Za-z0-9\s&.,'+-]{1,50}?)(?:\s*(?:₹|INR|USD|EUR|GBP|via|on|for|amount|total|\n|\r|$))/i,
    /^([A-Z][A-Z0-9\s&.,'+-]+?)\s+(?:Paid Successfully|Payment Receipt|Tax Invoice)/im,
    /^([A-Z][A-Z0-9\s&.,'+-]+?)\s*[₹$€£]/im,
  ];
  for (const pattern of paidToPatterns) {
    const match = body.match(pattern);
    if (match && match[1]) {
      const candidate = cleanCandidateMerchant(match[1]);
      if (candidate) return candidate;
    }
  }

  // 4. Subject heuristics ("Your Figma receipt", "Your Nike Order")
  const subjectPatterns = [
    /(?:your|the)\s+([A-Za-z0-9&.,'+-\s]{2,40}?)\s+(?:order|receipt|subscription|membership|invoice|statement|payment)\b/i,
    /(?:receipt|invoice|payment)\s+(?:for|from)\s+([A-Za-z0-9\s&.,'+-]{2,50})/i,
  ];
  for (const pat of subjectPatterns) {
    const match = subject.match(pat);
    if (match && match[1]) {
      const candidate = cleanCandidateMerchant(match[1]);
      if (candidate && !/^(new|recent|online|latest|first|monthly|yearly|annual|subscription|your|the)$/i.test(candidate)) {
        return candidate.charAt(0).toUpperCase() + candidate.slice(1);
      }
    }
  }

  // 5. Sender domain extraction (e.g. billing@mailer.linear.app -> Linear)
  const emailAddrMatch = from.match(/([a-zA-Z0-9._%+-]+)@([a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/);
  if (emailAddrMatch && emailAddrMatch[2]) {
    const hostParts = emailAddrMatch[2].toLowerCase().split(".");
    const ignorableSubdomains = new Set([
      "mail",
      "mailer",
      "email",
      "notifications",
      "notification",
      "notify",
      "billing",
      "support",
      "help",
      "info",
      "receipts",
      "service",
      "auto-confirm",
      "orders",
      "no-reply",
      "noreply",
      "accounts",
      "team",
      "e",
      "em",
      "mg",
      "bounce",
    ]);
    const tldAndCommon = new Set([
      "com",
      "in",
      "org",
      "net",
      "co",
      "io",
      "ai",
      "app",
      "dev",
      "sh",
      "tv",
      "me",
      "uk",
      "us",
      "ca",
      "au",
      "de",
      "fr",
      "cloud",
    ]);
    const nonGeneric = hostParts.filter((part) => !ignorableSubdomains.has(part) && !tldAndCommon.has(part));
    const rawDomain = nonGeneric[0] || hostParts[0];
    const commonProviders = new Set([
      "gmail",
      "google",
      "yahoo",
      "outlook",
      "hotmail",
      "icloud",
      "razorpay",
      "stripe",
      "paddle",
      "lemonsqueezy",
      "gumroad",
      "chargebee",
      "recurly",
      "fastspring",
      "paypal",
      "paytm",
      "phonepe",
      "cashfree",
      "sendgrid",
      "amazonses",
      "mailgun",
      "postmark",
    ]);
    if (rawDomain && rawDomain.length >= 2 && !commonProviders.has(rawDomain)) {
      return rawDomain.charAt(0).toUpperCase() + rawDomain.slice(1);
    }
  }

  return "Unknown";
}

function resolveMerchantContext(email = {}) {
  const norm = normalizeEmailContent(email);
  const explicitLabel = extractExplicitMerchantLabel(email);
  const extracted = extractMerchant(email);
  const catalogMatch = resolveCatalogMerchant(
    { from: norm.from, subject: norm.subject, body: norm.body, text: norm.rawCombined },
    explicitLabel
  );

  // Special Apple Store / Subscription fallback preservation
  let resolvedServiceName = catalogMatch?.serviceName || extracted;
  if (catalogMatch?.entry?.id === "apple") {
    const appleLegacy = disambiguateKnownBrand(`${extracted} ${norm.collapsedText}`, norm.from);
    if (appleLegacy) resolvedServiceName = appleLegacy;
  }

  // If explicit unknown merchant label exists (e.g. "Merchant: Acme Cloud"), keep it over domain
  if (explicitLabel && (!catalogMatch || !catalogMatch.entry)) {
    resolvedServiceName = explicitLabel;
  }

  if (!resolvedServiceName || resolvedServiceName === "Unknown") {
    const disambiguated = disambiguateKnownBrand(`${extracted} ${norm.collapsedText}`, norm.from);
    resolvedServiceName = disambiguated || extracted;
  }

  const merchantName = catalogMatch?.merchantName || resolvedServiceName;
  const productName = catalogMatch?.productName || resolvedServiceName;
  const billingProcessor = catalogMatch?.billingProcessor || getBillingProcessorName(norm.from, norm.rawCombined);
  const planName = extractPlanFromEmail({
    subject: norm.subject,
    body: norm.body,
    catalogMatch,
  });
  const paymentMethod = extractPaymentMethod(norm.rawCombined);
  const merchantCategory = classifyMerchantCategory(resolvedServiceName, {
    merchantCategory: catalogMatch?.merchantCategory || null,
    product_name: productName,
    plan_name: planName,
    from: norm.from,
    subject: norm.subject,
    body: norm.body,
  });

  return {
    serviceName: resolvedServiceName,
    merchantName,
    productName,
    planName,
    paymentMethod,
    billingProcessor,
    merchantCategory,
    isAiService: Boolean(catalogMatch?.isAiService || merchantCategory === "AI Tools"),
    catalogMatch,
  };
}

function detectService(email = {}) {
  return resolveMerchantContext(email).serviceName;
}

function extractPlanName(email = {}) {
  const norm = normalizeEmailContent(email);
  const explicitLabel = extractExplicitMerchantLabel(email);
  const catalogMatch = resolveCatalogMerchant(
    { from: norm.from, subject: norm.subject, body: norm.body, text: norm.rawCombined },
    explicitLabel
  );
  return extractPlanFromEmail({
    subject: norm.subject,
    body: norm.body,
    catalogMatch,
  });
}

// ======================================================
// 4. AMOUNT, CURRENCY & TRANSACTION ID EXTRACTION
// ======================================================

const CURRENCY_TOKEN_MAP = {
  "₹": "INR",
  rs: "INR",
  "rs.": "INR",
  inr: "INR",
  $: "USD",
  "us$": "USD",
  usd: "USD",
  "ca$": "CAD",
  cad: "CAD",
  "a$": "AUD",
  aud: "AUD",
  "s$": "SGD",
  sgd: "SGD",
  "€": "EUR",
  eur: "EUR",
  "£": "GBP",
  gbp: "GBP",
  "¥": "JPY",
  jpy: "JPY",
  chf: "CHF",
  aed: "AED",
};

function mapCurrencyToken(token) {
  if (!token) return null;
  const key = String(token).trim().toLowerCase();
  return CURRENCY_TOKEN_MAP[key] || null;
}

function detectCurrencyFromText(text) {
  if (!text) return "INR";
  const lower = text.toLowerCase();
  if (text.includes("₹") || /\b(?:inr|rs\.?)\b/i.test(lower)) return "INR";
  if (/\bca\$/i.test(lower) || /\bcad\b/i.test(lower)) return "CAD";
  if (/\ba\$/i.test(lower) || /\baud\b/i.test(lower)) return "AUD";
  if (/\bs\$/i.test(lower) || /\bsgd\b/i.test(lower)) return "SGD";
  if (text.includes("$") || /\b(?:usd|us\$|us\s+dollars?)\b/i.test(lower)) return "USD";
  if (text.includes("€") || /\beur\b/i.test(lower)) return "EUR";
  if (text.includes("£") || /\bgbp\b/i.test(lower)) return "GBP";
  if (text.includes("¥") || /\bjpy\b/i.test(lower)) return "JPY";
  if (/\bchf\b/i.test(lower)) return "CHF";
  if (/\baed\b/i.test(lower)) return "AED";
  return "INR";
}

/**
 * Parses international numeric strings safely:
 * - US / IN: "1,299.50", "1,00,000.00", "20.00"
 * - EU / LATAM: "19,99", "1.299,50"
 */
function parseNumericAmount(numStr) {
  if (!numStr) return null;
  let cleaned = String(numStr).replace(/\s+/g, "").trim();
  if (!cleaned) return null;

  const hasComma = cleaned.includes(",");
  const hasDot = cleaned.includes(".");

  if (hasComma && hasDot) {
    const lastComma = cleaned.lastIndexOf(",");
    const lastDot = cleaned.lastIndexOf(".");
    if (lastComma > lastDot && /^\d{1,2}$/.test(cleaned.slice(lastComma + 1))) {
      // European format: 1.299,50 -> 1299.50
      cleaned = cleaned.replace(/\./g, "").replace(",", ".");
    } else {
      // Standard comma thousands: 1,299.50 -> 1299.50
      cleaned = cleaned.replace(/,/g, "");
    }
  } else if (hasComma) {
    const commaCount = (cleaned.match(/,/g) || []).length;
    const afterLastComma = cleaned.slice(cleaned.lastIndexOf(",") + 1);
    if (commaCount === 1 && /^\d{1,2}$/.test(afterLastComma)) {
      // Single decimal comma: 19,99 -> 19.99
      cleaned = cleaned.replace(",", ".");
    } else {
      // Thousands grouping: 1,299 or 1,00,000
      cleaned = cleaned.replace(/,/g, "");
    }
  } else if (hasDot) {
    const dotCount = (cleaned.match(/\./g) || []).length;
    if (dotCount > 1) {
      const afterLastDot = cleaned.slice(cleaned.lastIndexOf(".") + 1);
      if (/^\d{3}$/.test(afterLastDot)) {
        cleaned = cleaned.replace(/\./g, "");
      }
    }
  }

  const val = parseFloat(cleaned);
  return Number.isFinite(val) && val >= 0 ? val : null;
}

/**
 * Extracts payment amount and currency cleanly across international formats:
 * - Supports US/IN & EU localized decimals (1,299.00, 19,99 €, 1.299,50 EUR)
 * - Ignores negative discount lines when resolving primary charged total
 * - Prioritizes final paid totals (Amount Paid / Total Charged / Grand Total) over Subtotal/Tax/Discount
 */
function extractAmountAndCurrency(email = {}) {
  const norm = normalizeEmailContent(email);
  const searchSpace = [norm.rawCombined, norm.from].filter(Boolean).join("\n");

  let detectedAmount = null;
  let detectedCurrency = null;

  const CURR_PREFIX = "(?:₹|Rs\\.?|INR|CA\\$|US\\$|A\\$|S\\$|\\$|USD|€|EUR|£|GBP|AUD|CAD|SGD|¥|JPY|CHF|AED)";
  const NUM_PATTERN = "(\\d{1,3}(?:[,.]\\d{2,3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?)";

  // Extract optional itemized tax & discount amounts for transparency
  let taxAmount = null;
  let discountAmount = null;
  const taxMatch = searchSpace.match(
    new RegExp(`\\b(?:tax|vat|gst|igst|cgst|sgst|sales\\s+tax)\\b\\s*(?:\\([^)]*\\))?\\s*[:=\\-]?\\s*(${CURR_PREFIX})?\\s*${NUM_PATTERN}(?:\\s*(${CURR_PREFIX}))?`, "i")
  );
  if (taxMatch) {
    const parsedTax = parseNumericAmount(taxMatch[2]);
    if (parsedTax !== null && parsedTax > 0) taxAmount = parsedTax;
  }

  const discMatch = searchSpace.match(
    new RegExp(`\\b(?:discount|promo(?:tion)?|coupon|credit\\s+applied)\\b\\s*(?:\\([^)]*\\))?\\s*[:=\\-]?\\s*-?\\s*(${CURR_PREFIX})?\\s*-?\\s*${NUM_PATTERN}(?:\\s*(${CURR_PREFIX}))?`, "i")
  );
  if (discMatch) {
    const parsedDisc = parseNumericAmount(discMatch[2]);
    if (parsedDisc !== null && parsedDisc > 0) discountAmount = parsedDisc;
  }

  // Strip negative discount/credit lines from primary charge matching so "-$5.00" is never picked as the payment
  const sanitizedForCharge = searchSpace
    .split("\n")
    .filter((line) => !/^\s*(?:discount|promo(?:tion)?|coupon|savings|applied\s+credit)\b/i.test(line))
    .join("\n");

  // 1. Shorthand K notation (e.g. ₹4.1K)
  const shorthandRegex = new RegExp(`(${CURR_PREFIX})\\s*([\\d,.]+)\\s*K\\b`, "i");
  const shortMatch = sanitizedForCharge.match(shorthandRegex);
  if (shortMatch) {
    const val = parseNumericAmount(shortMatch[2]);
    if (val !== null && val > 0) {
      detectedAmount = Math.round(val * 1000 * 100) / 100;
      detectedCurrency = mapCurrencyToken(shortMatch[1]);
    }
  }

  // 2. Tiered explicit labeled amount patterns (final total paid > total > amount/price > paid phrase)
  if (detectedAmount === null) {
    const labeledTiers = [
      new RegExp(
        `\\b(?:total\\s+amount\\s+paid|amount\\s+paid|total\\s+paid|paid\\s+amount|amount\\s+charged|total\\s+charged|transaction\\s+amount|grand\\s+total|net\\s+amount|net\\s+payable|total\\s+due\\s+paid|total\\s+amount|billing\\s+amount)\\b\\s*[:=\\-]?\\s*(${CURR_PREFIX})?\\s*${NUM_PATTERN}(?:\\s*(${CURR_PREFIX}))?`,
        "i"
      ),
      new RegExp(
        `\\b(?:total|subscription\\s+fee)\\b\\s*[:=\\-]?\\s*(${CURR_PREFIX})?\\s*${NUM_PATTERN}(?:\\s*(${CURR_PREFIX}))?`,
        "i"
      ),
      new RegExp(
        `\\b(?:amount|price|fee)\\b\\s*[:=\\-]?\\s*(${CURR_PREFIX})?\\s*${NUM_PATTERN}(?:\\s*(${CURR_PREFIX}))?`,
        "i"
      ),
    ];

    for (const pat of labeledTiers) {
      const m = sanitizedForCharge.match(pat);
      if (m) {
        const val = parseNumericAmount(m[2]);
        if (val !== null && val > 0) {
          detectedAmount = val;
          detectedCurrency = mapCurrencyToken(m[1] || m[3]);
          break;
        }
      }
    }
  }

  if (detectedAmount === null) {
    const paidPhrasePat = new RegExp(`(${CURR_PREFIX})\\s*${NUM_PATTERN}\\s+(?=paid|payment|charged|debited|successfully)`, "i");
    const m = sanitizedForCharge.match(paidPhrasePat);
    if (m) {
      const val = parseNumericAmount(m[2]);
      if (val !== null && val > 0) {
        detectedAmount = val;
        detectedCurrency = mapCurrencyToken(m[1]);
      }
    }
  }

  // 3. Bare currency + number or number + currency anywhere in sanitized text
  if (detectedAmount === null) {
    const prefixCurrRegex = new RegExp(`(${CURR_PREFIX})\\s*${NUM_PATTERN}`, "i");
    const mPrefix = sanitizedForCharge.match(prefixCurrRegex);
    if (mPrefix) {
      const val = parseNumericAmount(mPrefix[2]);
      if (val !== null && val > 0) {
        detectedAmount = val;
        detectedCurrency = mapCurrencyToken(mPrefix[1]);
      }
    }
  }

  if (detectedAmount === null) {
    const suffixCurrRegex = new RegExp(`${NUM_PATTERN}\\s*(INR|USD|EUR|GBP|AUD|CAD|SGD|JPY|CHF|AED|€|£|\\$)`, "i");
    const mSuffix = sanitizedForCharge.match(suffixCurrRegex);
    if (mSuffix) {
      const val = parseNumericAmount(mSuffix[1]);
      if (val !== null && val > 0) {
        detectedAmount = val;
        detectedCurrency = mapCurrencyToken(mSuffix[2]);
      }
    }
  }

  // Respect explicit caller-supplied amount/currency when valid
  const finalAmount =
    typeof email.amount === "number" && Number.isFinite(email.amount) && email.amount > 0
      ? email.amount
      : detectedAmount;

  const finalCurrency =
    email.currency && email.currency !== "UNKNOWN"
      ? String(email.currency).toUpperCase()
      : detectedCurrency || detectCurrencyFromText(searchSpace);

  return {
    amount: finalAmount,
    currency: finalCurrency,
    tax_amount: taxAmount,
    discount_amount: discountAmount,
  };
}

function extractPaymentId(emailOrText) {
  const text =
    typeof emailOrText === "string"
      ? emailOrText
      : normalizeEmailContent(emailOrText).rawCombined;
  if (!text) return null;

  // 1. Standard gateway ID prefixes (Razorpay, Stripe, PayPal, etc.)
  const gatewayMatch = text.match(/\b(?:pay|pi|ch|txn|inv|sub|in)_[A-Za-z0-9]{6,}\b/i);
  if (gatewayMatch) return gatewayMatch[0];

  // 2. Labeled transaction/order/reference IDs
  const labeledPatterns = [
    /(?:transaction\s*(?:id|#|no\.?|number)|txn\s*(?:id|#|no\.?))\s*[:#=\-]?\s*([A-Za-z0-9][A-Za-z0-9_-]{3,40})/i,
    /(?:payment\s*(?:id|#|no\.?|ref(?:erence)?))\s*[:#=\-]?\s*([A-Za-z0-9][A-Za-z0-9_-]{3,40})/i,
    /(?:order\s*(?:id|#|no\.?|number))\s*[:#=\-]?\s*([A-Za-z0-9][A-Za-z0-9_-]{3,40})/i,
    /(?:reference\s*(?:id|#|no\.?|number)|ref\s*(?:id|no\.?|#))\s*[:#=\-]?\s*([A-Za-z0-9][A-Za-z0-9_-]{3,40})/i,
    /(?:receipt\s*(?:id|#|no\.?|number))\s*[:#=\-]?\s*([A-Za-z0-9][A-Za-z0-9_-]{3,40})/i,
    /(?:invoice\s*(?:id|#|no\.?|number))\s*[:#=\-]?\s*([A-Za-z0-9][A-Za-z0-9_-]{3,40})/i,
    /(?:utr\s*(?:no\.?|number)?|upi\s*ref(?:erence)?(?:\s*no\.?)?)\s*[:#=\-]?\s*([A-Za-z0-9]{8,30})/i,
  ];

  const forbidden = new Set([
    "the", "and", "for", "with", "from", "your", "date", "status", "paid",
    "email", "total", "amount", "success", "successful", "failed", "pending",
    "completed", "confirmed", "billing", "monthly", "yearly",
  ]);

  for (const pat of labeledPatterns) {
    const m = text.match(pat);
    if (m && m[1]) {
      const id = m[1].trim();
      if (!forbidden.has(id.toLowerCase())) {
        return id;
      }
    }
  }

  return null;
}

// ======================================================
// 5. BILLING CYCLE & SUBSCRIPTION STATUS DETECTION
// ======================================================

function detectBillingCycle(emailOrText) {
  const text =
    typeof emailOrText === "string"
      ? emailOrText.toLowerCase()
      : normalizeEmailContent(emailOrText).transactionalText;

  // Custom explicit interval (e.g. "every 2 months", "every 14 days")
  const customMatch = text.match(/\bevery\s+(\d+)\s+(days?|weeks?|months?)\b/i);
  if (customMatch) {
    const count = Number(customMatch[1]);
    const unit = customMatch[2].toLowerCase();
    if (unit.startsWith("month") && count === 3) return "quarterly";
    if (unit.startsWith("month") && count === 6) return "half-yearly";
    if (unit.startsWith("month") && count === 12) return "yearly";
    if (unit.startsWith("month") && count === 1) return "monthly";
    if (unit.startsWith("week") && count === 1) return "weekly";
    return `every ${count} ${unit}`;
  }

  if (/\b(half[- ]yearly|semi[- ]annual(?:ly)?|biannual(?:ly)?|bi[- ]annual(?:ly)?)\b/i.test(text)) {
    return "half-yearly";
  }
  if (/\b(quarterly|every\s+quarter|per\s+quarter|\/quarter)\b/i.test(text)) {
    return "quarterly";
  }
  if (/\b(monthly|per\s+month|\/mo\b|\/month\b|every\s+month|month-to-month|\(monthly\))\b/i.test(text)) {
    return "monthly";
  }
  if (/\b(yearly|annual|annually|per\s+year|every\s+year|\/yr\b|\/year\b|yearly\s+plan|\(yearly\)|\(annual\))\b/i.test(text)) {
    return "yearly";
  }
  if (/\b(weekly|per\s+week|every\s+week|\/week\b|\/wk\b|\(weekly\))\b/i.test(text)) {
    return "weekly";
  }

  return "unknown";
}

function detectSubscriptionStatus(email) {
  const text = normalizeEmailContent(email).transactionalText;
  // Strip conditional/legal disclaimer phrasing ("until canceled", "unless cancelled", "cancel anytime")
  // so active welcome/receipt emails with standard cancellation terms stay "active".
  const strippedTerms = text
    .replace(/\b(?:until|unless|before|if\s+not)\s+cancel(?:l)?ed\b/gi, " ")
    .replace(/\bcancel(?:l)?ation\s+policy\b/gi, " ")
    .replace(/\b(?:expired\s+(?:credit\s+|debit\s+|payment\s+)?card|(?:credit\s+|debit\s+|payment\s+)?card\s+(?:has\s+|is\s+)?expired)\b/gi, " ");
  if (
    /\b(?:subscription|membership|plan|account)\s+(?:has\s+been\s+|is\s+|was\s+)?cancel(?:l)?ed\b/i.test(strippedTerms) ||
    /\b(?:successfully\s+cancel(?:l)?ed|cancel(?:l)?ation\s+(?:confirmation|confirmed|notice|request\s+received)|status\s*[:=\-]\s*cancel(?:l)?ed)\b/i.test(strippedTerms)
  ) {
    return "cancelled";
  }
  if (/\b(paused|on\s+hold)\b/i.test(strippedTerms)) return "paused";
  if (/\b(expired|ended)\b/i.test(strippedTerms)) return "expired";
  if (/\b(upcoming|starts\s+on|will\s+begin)\b/i.test(strippedTerms)) return "upcoming";
  return "active";
}

// ======================================================
// 6. GLOBAL CONTEXTUAL PAYMENT EVIDENCE VALIDATION
// ======================================================

/**
 * Evaluates payment completion, failure, pending, unpaid, trial, authorization,
 * refund, and contradictory evidence across ANY merchant email format.
 *
 * Returns { rejected: boolean, reason: string | null, status: string, diagnostics: object }
 */
function evaluatePaymentEvidence(email = {}) {
  const norm = normalizeEmailContent(email);
  const text = norm.collapsedText;
  const lineText = norm.rawCombined;

  // --- NEGATIVE SIGNALS ---
  // 1. Explicit Failure / Declined
  const failureStatusLine =
    /(?:payment\s+status|transaction\s+status|txn\s+status|order\s+status|billing\s+status|status)\s*(?:[:=\-]|is|\s)+\s*(?:payment\s+)?(?:failed|declined|unsuccessful|not\s+completed|rejected|error)\b/i.test(
      lineText
    );
  const failurePhrases = [
    /(?<!\bif\s+(?:your\s+)?)\b(payment\s+(?:has\s+|was\s+|is\s+)?failed|failed\s+payment|payment\s+(?:was\s+|is\s+)?declined|declined\s+payment)\b/i,
    /\b(unsuccessful\s+payment|payment\s+(?:was\s+|is\s+)?unsuccessful|payment\s+(?:was\s+)?not\s+completed|payment\s+(?:was\s+)?not\s+successful)\b/i,
    /\b(transaction\s+failed|failed\s+transaction|transaction\s+declined|charge\s+failed)\b/i,
    /\b(could\s+not\s+process\s+(?:your\s+)?payment|payment\s+could\s+not\s+be\s+processed|unable\s+to\s+charge|unable\s+to\s+process\s+(?:your\s+)?payment)\b/i,
    /\b(card\s+(?:was\s+)?declined|payment\s+error|direct\s+debit\s+returned|payment\s+rejected|bank\s+declined|declined\s+by\s+(?:your\s+)?bank|insufficient\s+funds)\b/i,
  ];
  const hasFailure = failureStatusLine || failurePhrases.some((p) => p.test(text));

  // 2. Explicit Refund / Reversal
  const refundStatusLine =
    /(?:payment\s+status|transaction\s+status|refund\s+status|status)\s*(?:[:=\-]|is|\s)+\s*(?:refunded|reversed|chargeback)\b/i.test(
      lineText
    );
  const refundPhrases = [
    /\b(refund\s+(?:has\s+been\s+)?(?:issued|processed|completed|approved|initiated|credited)|refund\s+of|total\s+refund\s+amount)\b/i,
    /\b((?:amount|payment|order)\s+(?:was\s+|has\s+been\s+)?refunded|we(?:'ve|\s+have)?\s+refunded|payment\s+reversed|chargeback)\b/i,
  ];
  const hasRefund = refundStatusLine || refundPhrases.some((p) => p.test(text));

  // 3. Explicit Cancellation notices
  const cancellationPatterns = [
    /\b(subscription\s+(?:has\s+been\s+|was\s+|is\s+)?(?:cancelled|canceled)|membership\s+(?:has\s+been\s+|was\s+|is\s+)?(?:cancelled|canceled)|cancellation\s+confirmation|cancellation\s+request\s+received|(?:subscription|membership|plan)\s+cancellation\s+(?:is\s+|was\s+)?(?:confirmed|complete))\b/i,
    /\b(has\s+been\s+(?:cancelled|canceled)|was\s+(?:cancelled|canceled)|successfully\s+(?:cancelled|canceled))\b/i,
  ];
  const hasCancellation = cancellationPatterns.some((p) => p.test(text));

  // 3b. Explicit Subscription Expiry & Pause notices (only when not a strong renewal charge)
  const expiredPatterns = [
    /\b(?:subscription|membership|plan)\s+(?:has\s+|was\s+|is\s+)?expired\b/i,
    /\b(?:free\s+trial|your\s+trial|trial\s+period)\s+(?:has\s+|was\s+)?(?:expired|ended)\b/i,
    /\b(?:subscription|membership)\s+ended\s+on\b/i,
  ];
  const hasExpired = expiredPatterns.some((p) => p.test(text));

  const pausedPatterns = [
    /\b(?:subscription|membership|plan)\s+(?:has\s+been\s+|is\s+)?(?:paused|put\s+on\s+hold)\b/i,
    /\bsuccessfully\s+paused\s+(?:your\s+)?(?:subscription|membership|plan)\b/i,
  ];
  const hasPaused = pausedPatterns.some((p) => p.test(text));

  // 4. Authorization / Payment Method Verification ONLY
  const authOrVerificationPatterns = [
    /\b(payment\s+authorization(?:\s+successful|\s+confirmed|\s+approved)?|card\s+authorization(?:\s+successful)?|pre-?authorization(?:\s+hold)?|authorization\s+hold|temporary\s+hold|pending\s+authorization)\b/i,
    /\b(payment\s+method\s+verif(?:ied|ication)|card\s+verif(?:ied|ication)|verify\s+(?:your\s+)?(?:card|payment\s+method)|micro-?deposit|verification\s+charge)\b/i,
  ];
  const hasAuthOnly = authOrVerificationPatterns.some((p) => p.test(text));

  // 5. Explicit Pending / Processing / Awaiting
  const pendingStatusLine =
    /(?:payment\s+status|transaction\s+status|order\s+status|billing\s+status|status)\s*(?:[:=\-]|is|\s)+\s*(?:payment\s+)?(?:pending|processing|initiated|awaiting(?:\s+payment)?(?:\s+confirmation)?|in\s+progress|under\s+review)\b/i.test(
      lineText
    );
  const pendingPhrases = [
    /\b(payment\s+(?:is\s+)?pending|pending\s+payment|transaction\s+pending|order\s+pending)\b/i,
    /\b(processing\s+payment|payment\s+(?:is\s+)?processing|payment\s+being\s+processed)\b/i,
    /\b(payment\s+initiated|transaction\s+initiated|order\s+initiated)\b/i,
    /\b(awaiting\s+(?:payment\s+)?confirmation|pending\s+confirmation|awaiting\s+transaction\s+confirmation|awaiting\s+payment|payment\s+in\s+progress)\b/i,
    /\b(payment\s+under\s+review|transaction\s+under\s+review)\b/i,
  ];
  const hasPending = pendingStatusLine || pendingPhrases.some((p) => p.test(text));

  // 6. Trial Started / Activated without charge
  const trialStartedPatterns = [
    /\b(free\s+trial\s+(?:has\s+)?(?:started|begun|activated)|welcome\s+to\s+your\s+free\s+trial|start(?:ed)?\s+your\s+\d+-day\s+(?:free\s+)?trial)\b/i,
    /\b(trial\s+(?:has\s+)?(?:started|begun|activated)|trial\s+activation\s+confirmed|start(?:ed)?\s+your\s+trial)\b/i,
    /\b(no\s+charge(?:\s+today)?|won't\s+be\s+charged(?:\s+today)?|will\s+not\s+be\s+charged(?:\s+today)?|free\s+for\s+\d+\s+days)\b/i,
    /\b(enjoy\s+your\s+free\s+trial|trial\s+period\s+has\s+begun)\b/i,
  ];
  const hasTrial = trialStartedPatterns.some((p) => p.test(text));

  // 7. Unpaid Invoice / Payment Required / Due
  const unpaidStatusLine =
    /(?:payment\s+status|transaction\s+status|invoice\s+status|billing\s+status|status)\s*(?:[:=\-]|is|\s)+\s*(?:unpaid|due|overdue|payment\s+required)\b/i.test(
      lineText
    );
  const unpaidPhrases = [
    /\b(invoice\s+(?:is\s+)?generated|bill\s+(?:is\s+)?generated|e-?bill\s+(?:is\s+)?generated|new\s+invoice\s+available|invoice\s+notice)\b/i,
    /\b(payment\s+due|bill\s+due|amount\s+due|invoice\s+due|payment\s+reminder|payment\s+required)\b/i,
    /\b(please\s+pay(?:\s+by)?|due\s+on|past\s+due|overdue|action\s+required\s*:\s*pay)\b/i,
  ];
  const hasUnpaid = unpaidStatusLine || unpaidPhrases.some((p) => p.test(text));

  // 8. Upcoming Renewal / Trial-Ending Reminders
  const reminderPatterns = [
    /\b(trial\s+(?:is\s+)?ending|trial\s+ends|free\s+trial\s+(?:will\s+)?expire|trial\s+expiration|trial\s+is\s+expiring)\b/i,
    /\b(renewal\s+reminder|upcoming\s+renewal|upcoming\s+payment|upcoming\s+bill)\b/i,
    /\b(will\s+be\s+charged|will\s+renew\s+on|subscription\s+expiring|will\s+be\s+(?:cancelled|canceled|deactivated))\b/i,
    /\b(action\s+required\s*:\s*update|update\s+payment\s+(?:method|details)|add\s+payment\s+details)\b/i,
  ];
  const hasReminder = reminderPatterns.some((p) => p.test(text));

  // 9. Subscription activation alone without charge
  const hasActivationWithoutCharge =
    /\b(subscription\s+(?:has\s+been\s+)?activated|membership\s+(?:has\s+been\s+)?activated)\b/i.test(text);

  // --- POSITIVE SIGNALS ---
  // A. Explicit positive status field
  const positiveStatusField =
    /(?:payment\s+status|transaction\s+status|txn\s+status|order\s+status|billing\s+status)\s*(?:[:=\-]|is|\s)+\s*(?:payment\s+)?(?:paid|successful|success|completed|confirmed|settled)\b/i.test(
      lineText
    ) ||
    /(?:^|[\r\n,;•|])\s*status\s*[:=\-]\s*(?:payment\s+)?(?:paid|successful|success|completed|settled)\b/im.test(
      lineText
    );

  // B. Strong payment confirmation phrases (ignoring negated/awaiting phrasing)
  const strongPositivePhrases = [
    /\b(paid\s+successfully|successfully\s+paid|payment\s+(?:was\s+|is\s+)?successful|payment\s+completed(?:\s+successfully)?|payment\s+(?:is\s+)?confirmed)\b/i,
    /(?<!awaiting\s+)(?<!pending\s+)\bpayment\s+confirmation\b/i,
    /\b(we(?:'ve|\s+have)?\s+(?:\w+\s+)?received\s+your\s+payment|your\s+payment\s+(?:has\s+been\s+|was\s+)?received|payment\s+has\s+been\s+received|payment\s+received)\b/i,
    /\b(thank\s+you\s+for\s+your\s+payment|thanks\s+for\s+your\s+payment|thank\s+you\s+for\s+the\s+payment)\b/i,
    /\b(subscription\s+payment\s+(?:was\s+)?successful|your\s+subscription\s+payment\s+(?:was\s+)?successful|recurring\s+payment\s+(?:was\s+)?(?:processed|completed)\s+successfully)\b/i,
    /\b(subscription\s+renewed|membership\s+renewed|plan\s+renewed)\b/i,
    /\b(transaction\s+(?:was\s+)?successful|successful\s+transaction|transaction\s+completed(?:\s+successfully)?)\b/i,
    /\b(charged\s+successfully|billed\s+successfully|auto-?debit\s+(?:was\s+)?successful|debited\s+successfully|amount\s+debited(?:\s+successfully)?)\b/i,
    /\b(has\s+been\s+debited|was\s+debited|your\s+(?:card|account)\s+(?:has\s+been|was)\s+charged)\b/i,
    /\b(receipt\s+for\s+your\s+payment|payment\s+receipt|tax\s+invoice\s+paid|invoice\s+paid|paid\s+in\s+full)\b/i,
    /\b((?:you(?:'ve|\s+have)?\s+)?successfully\s+subscribed(?:\s+to)?|subscribed\s+successfully)\b/i,
    /\b((?:your\s+)?(?:subscription|membership|plan)\s+(?:has\s+been\s+|is\s+)?confirmed|(?:subscription|membership)\s+confirmation)\b/i,
    /\b((?:thank\s+you|thanks)\s+for\s+subscribing(?:\s+to)?|welcome\s+to\s+your\s+(?:paid\s+)?subscription)\b/i,
  ];
  const hasStrongPhrase = strongPositivePhrases.some((p) => p.test(text));

  // C. Labeled paid amount WITH valid payment/transaction confirmation context (NOT bare/promo)
  const hasPaidAmountLabel =
    /\b(?:total\s+paid|amount\s+paid|paid\s+amount|total\s+amount\s+paid|amount\s+charged|total\s+charged)\s*[:=\-\s]*(?:[₹$€£]|INR|Rs\.?|USD|EUR|GBP|AUD|CAD|SGD|JPY|CHF|AED|CA\$|A\$|S\$|US\$)?\s*[\d.,]+\b/i.test(
      lineText
    );
  const hasTransactionContext =
    /\b(receipt|invoice|transaction|txn|payment\s+id|order\s+#|order\s+id|order\s+date|payment\s+method|paid\s+via|paid\s+with|paid\s+on|date\s+paid|charged\s+on|card\s+ending|upi|utr|thank\s+you|payment\s+confirmed|successfully\s+subscribed|subscription\s+confirmed|billing\s+cycle|next\s+(?:billing|renewal|payment|charge))\b/i.test(
      text
    );
  const hasPromoOrConditionalNoise =
    /\b(if\s+you|would\s+be|could\s+save|limited\s+time\s+offer|discount\s+offer|promotional|save\s+\d+%|estimated)\b/i.test(
      text
    );
  const hasPaidAmountWithContext = hasPaidAmountLabel && hasTransactionContext && !hasPromoOrConditionalNoise;

  // D. General receipt / retail purchase / confirmed order completion signals
  const generalReceiptSignals = [
    /\b(order\s+confirmed|order\s+confirmation|purchase\s+confirmed|purchase\s+confirmation)\b/i,
    /\b(thank\s+you\s+for\s+your\s+(?:purchase|order|subscription|membership)|thanks\s+for\s+your\s+(?:purchase|order|subscription|membership))\b/i,
    /\b(your\s+receipt\s+from|receipt\s+from|billed\s+by|paid\s+via|paid\s+with)\b/i,
    /\b(you\s+made\s+a\s+payment|you(?:'ve|\s+have)?\s+paid)\b/i,
    /\b(paid\s+to\s+[A-Za-z0-9]|payment\s+to\s+[A-Za-z0-9])\b/i,
    /\b(receipt\s+for\s+your\s+(?:subscription|membership|plan)|subscription\s+receipt|here(?:'s|\s+is)\s+your\s+receipt)\b/i,
    /\b(order\s+date\b.*\bpayment\s+method|payment\s+method\b.*\border\s+date)\b/i,
  ];
  const hasGeneralReceipt = generalReceiptSignals.some((p) => p.test(text));

  const hasStrongPositive = positiveStatusField || hasStrongPhrase || hasPaidAmountWithContext;
  const hasSettlementProof = /\b(debited|payment\s+completed|charged\s+successfully|payment\s+received|paid\s+in\s+full)\b/i.test(
    text
  );

  const diagnostics = {
    positiveStatusField,
    hasStrongPhrase,
    hasPaidAmountWithContext,
    hasGeneralReceipt,
    hasFailure,
    hasPending,
    hasAuthOnly,
    hasUnpaid,
    hasTrial,
    hasReminder,
    hasRefund,
    hasCancellation,
    hasExpired,
    hasPaused,
  };

  // --- DECISION MATRIX (STRICT PRIORITY & CONFLICT HANDLING) ---

  // 1. Refund notifications never create new successful payments
  if (hasRefund) {
    return { rejected: true, reason: "refund_reversal", status: "refunded", diagnostics };
  }

  // 2. Contradictory evidence (explicit strong completion + explicit failure/pending/unpaid) -> NEEDS_REVIEW
  if (hasStrongPositive && (hasFailure || hasPending || hasUnpaid)) {
    return { rejected: true, reason: "contradictory_payment_evidence", status: "needs_review", diagnostics };
  }

  // 3. Explicit Failure / Declined
  if (hasFailure) {
    return { rejected: true, reason: "payment_failed", status: "failed", diagnostics };
  }

  // 4. Explicit Cancellation without charge
  if (hasCancellation) {
    return { rejected: true, reason: "subscription_cancelled", status: "cancelled", diagnostics };
  }

  // 4b. Explicit Expired / Paused subscription notice without completed charge
  if (hasExpired && !hasStrongPositive) {
    return { rejected: true, reason: "subscription_expired", status: "expired", diagnostics };
  }
  if (hasPaused && !hasStrongPositive) {
    return { rejected: true, reason: "subscription_paused", status: "paused", diagnostics };
  }

  // 5. Authorization / Card Verification ONLY (e.g. "Payment authorization successful" without debit)
  if (hasAuthOnly && !hasSettlementProof) {
    return { rejected: true, reason: "authorization_or_verification_only", status: "pending", diagnostics };
  }

  // 6. Explicit Pending / Processing / Awaiting
  if (hasPending) {
    return { rejected: true, reason: "payment_pending", status: "pending", diagnostics };
  }

  // 7. Trial started / activated without charge
  if (
    hasTrial &&
    (!hasStrongPositive || /\b(no\s+charge|won't\s+be\s+charged|will\s+not\s+be\s+charged|free\s+for\s+\d+\s+days)\b/i.test(text))
  ) {
    return { rejected: true, reason: "trial_activation_without_payment", status: "trial", diagnostics };
  }

  // 8. Invoice generated / Unpaid / Due without payment confirmation
  if (hasUnpaid && !hasStrongPositive) {
    return { rejected: true, reason: "invoice_unpaid", status: "unpaid", diagnostics };
  }

  // 9. Upcoming renewal / Trial-ending reminder without payment confirmation
  if (hasReminder && !hasStrongPositive) {
    return { rejected: true, reason: "unconfirmed_reminder", status: "unpaid", diagnostics };
  }

  // 10. Subscription activation alone without charge confirmation
  if (hasActivationWithoutCharge && !hasStrongPositive) {
    return { rejected: true, reason: "activation_without_payment", status: "needs_review", diagnostics };
  }

  // 11. Valid Completed Payment Evidence
  if (hasStrongPositive || hasGeneralReceipt) {
    return { rejected: false, reason: null, status: "completed", diagnostics };
  }

  // 12. Insufficient evidence -> NEEDS_REVIEW (excluded from Payments page & totals)
  return { rejected: true, reason: "missing_payment_evidence", status: "needs_review", diagnostics };
}

function isFailedOrPendingOrUnconfirmed(email) {
  return evaluatePaymentEvidence(email);
}

function isUnconfirmedNotice(email) {
  return evaluatePaymentEvidence(email).rejected;
}

// ======================================================
// 7. CLASSIFY: SUBSCRIPTION VS. PAYMENT VS. NEEDS_REVIEW
// ======================================================

function isSubscriptionEmail(email) {
  const { transactionalText } = normalizeEmailContent(email);

  // Explicit single credit pack / top-up purchases (without recurring/auto-recharge) are NOT subscriptions
  const isPrepaidTopUpPack =
    /\b(one-?time\s+(?:payment|purchase|charge|fee|top-?up|credit\s+pack)|prepaid\s+credits?|credit\s+pack)\b/i.test(
      transactionalText
    ) &&
    !/\b(auto-?recharge|auto-?renew|recurring|subscription\s+renewed|monthly\s+plan|annual\s+plan)\b/i.test(
      transactionalText
    );
  if (isPrepaidTopUpPack) {
    return false;
  }

  const subscriptionKeywords = [
    /\b(subscription\s+renewed|subscription\s+renewal|subscription\s+payment|subscription\s+fee|recurring\s+subscription)\b/i,
    /\b(successfully\s+subscribed|subscribed\s+successfully|thank\s+you\s+for\s+subscribing|thanks\s+for\s+subscribing)\b/i,
    /\b(subscription\s+(?:is\s+|has\s+been\s+)?(?:confirmed|started|activated)|subscription\s+confirmation|plan\s+renewal|subscription\s+invoice)\b/i,
    /\b(membership\s+(?:is\s+|has\s+been\s+)?activated|membership\s+started)\b/i,
    /\b((?:e-?mandate|upi\s+autopay|autopay\s+mandate|standing\s+instruction|nach\s+mandate|recurring\s+mandate)\s*(?:created|approved|enabled|registered|set\s*up)?)\b/i,
    /\b(automatically\s+renews?(?:\s+(?:monthly|annually|yearly|weekly|quarterly))?|will\s+automatically\s+renew)\b/i,
    /\b((?:monthly|annual|yearly|weekly|quarterly)\s+subscription(?:\s+payment)?)\b/i,
    /\b(recurring\s+(?:payment|charge|bill|billing)|auto-?debit|auto-?recharge)\b/i,
    /\b(monthly\s+plan|annual\s+plan|yearly\s+plan|quarterly\s+plan|weekly\s+plan|half[- ]yearly\s+plan|semi[- ]annual\s+plan|billed\s+monthly|billed\s+annually|billed\s+yearly)\b/i,
    /\b(membership\s+renewed|membership\s+renewal|membership\s+fee|your\s+membership\s+is\s+active)\b/i,
    /\b(auto-?renew(?:al|ed|s)?|will\s+renew(?:\s+on)?|renews?(?:\s+on)?)\b/i,
    /\b(billing\s+cycle|billing\s+period|next\s+billing|next\s+renewal|next\s+payment(?:\s+date)?|next\s+charge|renewal\s+date)\b/i,
    /\b(plan\s+upgraded|upgraded\s+(?:your\s+)?plan|upgraded\s+to|downgraded\s+to|switched\s+to\s+(?:the\s+)?(?:pro|plus|max|team|business|enterprise)|seat\s+subscription|seats\s+billed)\b/i,
    /\b(subscribed\s+to|subscribing\s+to)\b/i,
    /\b(subscription)\b/i,
    /\/(?:mo|month|yr|year|week|wk|quarter)\b/i,
    /\b(?:monthly|yearly|annual|annually|quarterly|half[- ]yearly|semi[- ]annual(?:ly)?|biannual(?:ly)?|weekly)\b/i,
  ];

  // Exclude pure physical retail order confirmations unless explicit billing cycle/renewal signals exist
  const hasExplicitRetailOrder =
    /\b(shipping\s+address|delivery\s+address|tracking\s+number|delivered\s+to|shipped\s+to|items?\s+ordered|package\s+details)\b/i.test(
      transactionalText
    );
  const hasExplicitCycle =
    /\b(billing\s+cycle|next\s+billing|next\s+renewal|renews?\s+on|auto-?renew|monthly\s+plan|annual\s+plan|yearly\s+plan|subscription\s+renewed|membership\s+renewed)\b/i.test(
      transactionalText
    );

  if (hasExplicitRetailOrder && !hasExplicitCycle) {
    return false;
  }

  return subscriptionKeywords.some((pattern) => pattern.test(transactionalText));
}

function isStandardPurchaseEmail(email) {
  if (isSubscriptionEmail(email)) {
    return false;
  }
  const { transactionalText } = normalizeEmailContent(email);

  const nonRecurringPatterns = [
    /\b(one-?time\s+(?:payment|purchase|charge|fee|top-?up|credit\s+pack)|prepaid\s+credits?|credit\s+pack|api\s+top-?up)\b/i,
    /\b(order\s+confirmation|order\s+confirmed|items?\s+ordered)\b/i,
    /\b(shipping\s+address|delivery\s+address|tracking\s+number|delivered\s+to|shipped\s+to)\b/i,
    /\b(item\s+summary|cart\s+subtotal|order\s+summary|package\s+details)\b/i,
    /\b(ticket\s+confirmed|booking\s+confirmed|boarding\s+pass|flight\s+booking|hotel\s+booking)\b/i,
    /\b(food\s+order|restaurant\s+bill|ride\s+receipt|trip\s+receipt)\b/i,
    /\b(single\s+(?:purchase|ticket|item|course|event))\b/i,
    /\b(successful\s+transaction|transaction\s+amount|superprofile)\b/i,
  ];

  return nonRecurringPatterns.some((pattern) => pattern.test(transactionalText));
}

// ======================================================
// 8. MASTER PAYMENT DETECTION & CLASSIFICATION
// ======================================================

function detectPayment(email) {
  if (!email || typeof email !== "object") {
    return null;
  }

  // 1. Filter out spam / non-financial emails (OTP, password resets, job alerts)
  if (isNonSubscriptionEmail(email)) {
    return null;
  }

  const norm = normalizeEmailContent(email);

  // 2. Resolve Service, Merchant, Product, Plan, Payment Method & Category
  const merchantCtx = resolveMerchantContext(email);
  const serviceName = merchantCtx.serviceName;
  const planName = merchantCtx.planName;

  // 3. Evaluate transaction status & evidence
  const validation = evaluatePaymentEvidence(email);

  // 4. Extract and validate amount & currency
  const { amount, currency, tax_amount, discount_amount } = extractAmountAndCurrency(email);

  // If amount is missing/<=0 and not a trial, failed, cancelled, or refund notice, skip
  if (
    (amount === null || amount <= 0) &&
    validation.status !== "trial" &&
    validation.status !== "failed" &&
    validation.status !== "refunded" &&
    validation.status !== "cancelled" &&
    validation.status !== "expired" &&
    validation.status !== "paused"
  ) {
    return null;
  }

  const finalAmount = amount || 0;

  // 5. Extract Payment Date & Explicit Next Renewal Date (timezone-safe)
  const { renewalDate: bodyRenewalDate, paymentDate: bodyPaymentDate } = extractLabeledDates(norm.rawCombined);

  let paymentDate = null;
  if (email.date) {
    paymentDate = toPaymentTimestamp(email.date);
  }
  if (!paymentDate && bodyPaymentDate) {
    paymentDate = bodyPaymentDate;
  }
  if (!paymentDate) {
    paymentDate = new Date();
  }

  // 6. Billing cycle & transaction ID
  const extractedCycle = detectBillingCycle(email);
  const cycle =
    email.billingCycle && email.billingCycle !== "unknown"
      ? email.billingCycle
      : extractedCycle;

  const paymentId = email.paymentId || extractPaymentId(email) || null;

  const hasRecurring = isSubscriptionEmail(email);
  const hasStandardPurchase = isStandardPurchaseEmail(email);

  // Pure subscription fallback via extensible catalog (AI platforms & pure recurring SaaS)
  // ONLY triggers when the email does NOT look like a standard single purchase / prepaid credit pack
  const legacyPureMerchants = new Set([
    "Netflix",
    "Spotify",
    "ChatGPT",
    "ChatGPT Plus",
    "Canva",
    "Disney+ Hotstar",
    "Disney+",
    "Adobe",
    "Microsoft 365",
    "YouTube Premium",
    "Apple Subscription",
    "AWS",
    "GitHub Copilot",
  ]);
  const isPureSubscriptionMerchant =
    legacyPureMerchants.has(serviceName) ||
    (merchantCtx.isAiService && !/\b(api\s+credits|credit\s+pack|top-?up|prepaid)\b/i.test(norm.transactionalText));

  const isSubscriptionType =
    hasRecurring ||
    validation.status === "cancelled" ||
    validation.status === "expired" ||
    validation.status === "paused" ||
    validation.status === "trial" ||
    (isPureSubscriptionMerchant && !hasStandardPurchase);

  const cycleResolution = resolveBillingCycle({
    explicitCycle: cycle,
    textHint: norm.transactionalText,
  });
  const finalCycle = isSubscriptionType ? cycleResolution.billing_cycle : null;
  const subIdMatch = norm.rawCombined.match(/\b(sub_[A-Za-z0-9]{6,})\b/i);
  const providerSubscriptionId = email.providerSubscriptionId || (subIdMatch ? subIdMatch[1] : null);
  const hasMandateSignal =
    /\b(e-?mandate|upi\s+autopay|autopay\s+mandate|recurring\s+mandate|auto-?debit\s+mandate|mandate\s+created)\b/i.test(
      norm.transactionalText
    );
  const hasExplicitActivation =
    /\b(successfully\s+subscribed|subscription\s+(?:started|activated|confirmed)|membership\s+activated|auto-?renewal\s+enabled|automatically\s+renews?)\b/i.test(
      norm.transactionalText
    ) || hasMandateSignal;

  const isTrialExpired =
    validation.status === "expired" && /\btrial\b/i.test(norm.transactionalText);
  const lifecycleReasonMap = {
    completed: isSubscriptionType ? "Confirmed subscription payment / renewal" : "Completed payment",
    cancelled: "Explicit subscription cancellation notice",
    expired: isTrialExpired ? "Trial period expired without paid conversion" : "Explicit subscription expiration notice",
    paused: "Explicit subscription pause confirmation",
    trial: "Trial activation detected",
    failed: "Payment attempt failed / declined",
    refunded: "Payment refund or reversal",
    unpaid: "Renewal reminder or unpaid invoice notice",
    pending: "Pending payment or authorization",
  };
  const lifecycleEvidenceLabel = lifecycleReasonMap[validation.status] || validation.reason || null;

  // 7. Next Renewal Date resolution:
  // Priority: Explicit date -> Verified recurring cycle estimate -> Never invented when cycle is unknown
  const rawExplicitNext = email.nextBillingDate ? formatCalendarDate(email.nextBillingDate) : null;
  const renewalResolution = !validation.rejected && isSubscriptionType
    ? calculateRenewalDate({
        status: detectSubscriptionStatus(email),
        explicitRenewalDate: bodyRenewalDate || rawExplicitNext,
        lastPaymentDate: bodyPaymentDate || paymentDate,
        billingCycle: finalCycle || "unknown",
        customIntervalDays: cycleResolution.custom_interval_days,
        hasRecurringEvidence:
          hasRecurring ||
          hasExplicitActivation ||
          (finalCycle && finalCycle !== "unknown"),
        source: "gmail",
      })
    : { next_billing_date: null, renewal_type: "not_detected" };

  const nextBillingDate = renewalResolution.next_billing_date;

  const sharedRichFields = {
    merchant_name: merchantCtx.merchantName,
    product_name: merchantCtx.productName,
    merchant_category: merchantCtx.merchantCategory,
    payment_method: merchantCtx.paymentMethod,
    billing_provider: merchantCtx.billingProcessor,
    provider_subscription_id: providerSubscriptionId,
    renewal_type: renewalResolution.renewal_type,
    has_recurring_signal: hasRecurring,
    has_mandate: hasMandateSignal,
    has_explicit_activation: hasExplicitActivation,
    is_ai_service: merchantCtx.isAiService,
    tax_amount: tax_amount ?? null,
    discount_amount: discount_amount ?? null,
    lifecycle_evidence: lifecycleEvidenceLabel,
  };

  // Diagnostic decision log (safe: logs no secrets, tokens, or raw email content)
  const logDecision = (status, category, reason) => {
    if (process.env.PAYMENT_DIAGNOSTIC_LOGS !== "false") {
      console.log(
        `[PaymentDetector] merchant="${serviceName}" status="${status}" category="${category}" cycle="${finalCycle || "none"}" amount=${finalAmount} ${currency} renewal="${nextBillingDate || "none"}" reason="${reason}"`
      );
    }
  };

  // --------------------------------------------------
  // EXCLUDED / NON-COMPLETED TRANSACTIONS
  // (Preserved in DB with non-completed payment_status for audit/debugging)
  // --------------------------------------------------
  if (validation.rejected) {
    const categoryMap = {
      failed: "FAILED",
      pending: "PENDING",
      unpaid: "UNPAID",
      trial: "TRIAL",
      refunded: "REFUNDED",
      cancelled: "CANCELLED",
      expired: "EXPIRED",
      paused: "PAUSED",
      needs_review: "NEEDS_REVIEW",
    };
    const category = categoryMap[validation.status] || "NEEDS_REVIEW";
    const paymentType =
      validation.status === "needs_review"
        ? "needs_review"
        : isSubscriptionType
        ? "subscription"
        : hasStandardPurchase
        ? "payment"
        : "unclassified";

    logDecision(validation.status, category, validation.reason);

    const lifecycleStatus =
      validation.status === "trial"
        ? "trial"
        : validation.status === "expired"
        ? "expired"
        : validation.status === "paused"
        ? "paused"
        : validation.status === "cancelled"
        ? "cancelled"
        : detectSubscriptionStatus(email);

    return {
      payment_status: validation.status,
      category,
      payment_type: paymentType,
      service_name: serviceName,
      plan_name: planName,
      amount: finalAmount,
      currency,
      billing_cycle: isSubscriptionType ? finalCycle : null,
      next_billing_date: null,
      payment_date: paymentDate,
      source_email_id: email.gmailMessageId,
      payment_id: paymentId,
      subscription_status: lifecycleStatus,
      confidence: validation.status === "needs_review" ? 65 : 88,
      classification: category,
      classification_reason: validation.reason,
      needs_review: validation.status === "needs_review",
      ...sharedRichFields,
    };
  }

  // --------------------------------------------------
  // CASE 1: RECURRING SUBSCRIPTION PAYMENT (CONFIRMED COMPLETED)
  // --------------------------------------------------
  if (isSubscriptionType) {
    const subStatus = detectSubscriptionStatus(email);
    const reason = "Confirmed payment with recurring subscription signals";
    logDecision("completed", "SUBSCRIPTION", reason);

    return {
      payment_status: "completed",
      category: "SUBSCRIPTION",
      payment_type: "subscription",
      service_name: serviceName,
      plan_name: planName,
      amount: finalAmount,
      currency,
      billing_cycle: finalCycle || "unknown",
      next_billing_date: nextBillingDate,
      payment_date: paymentDate,
      source_email_id: email.gmailMessageId,
      payment_id: paymentId,
      subscription_status: subStatus,
      confidence: 95,
      classification: "SUBSCRIPTION",
      classification_reason: reason,
      ...sharedRichFields,
    };
  }

  // --------------------------------------------------
  // CASE 2: STANDARD PAYMENT (CONFIRMED COMPLETED)
  // --------------------------------------------------
  if (hasStandardPurchase) {
    const reason = "Confirmed completed standard purchase without recurring terms";
    logDecision("completed", "PAYMENT", reason);

    return {
      payment_status: "completed",
      category: "PAYMENT",
      payment_type: "payment",
      service_name: serviceName,
      plan_name: planName,
      amount: finalAmount,
      currency,
      billing_cycle: null,
      next_billing_date: null,
      payment_date: paymentDate,
      source_email_id: email.gmailMessageId,
      payment_id: paymentId,
      subscription_status: null,
      confidence: 92,
      classification: "PAYMENT",
      classification_reason: reason,
      ...sharedRichFields,
    };
  }

  // --------------------------------------------------
  // CASE 3: AMBIGUOUS TRANSACTION (NEEDS REVIEW)
  // --------------------------------------------------
  const reviewReason =
    "Payment confirmed, but transaction type is ambiguous (no recurring or retail order signals)";
  logDecision("needs_review", "NEEDS_REVIEW", reviewReason);

  return {
    payment_status: "needs_review",
    category: "NEEDS_REVIEW",
    payment_type: "needs_review",
    service_name: serviceName,
    plan_name: planName,
    amount: finalAmount,
    currency,
    billing_cycle: null,
    next_billing_date: null,
    payment_date: paymentDate,
    source_email_id: email.gmailMessageId,
    payment_id: paymentId,
    subscription_status: null,
    confidence: 65,
    classification: "NEEDS_REVIEW",
    classification_reason: reviewReason,
    needs_review: true,
    ...sharedRichFields,
  };
}

/**
 * Classifies an incoming email into explicit lifecycle event types.
 */
function classifyEmailEventType(email) {
  if (!email || typeof email !== "object" || isNonSubscriptionEmail(email)) {
    return {
      type: "PROMOTIONAL_OR_UNRELATED",
      isFinancialDebit: false,
      reason: "Non-financial or spam/security email",
    };
  }

  const evidence = evaluatePaymentEvidence(email);
  const text = getEmailText(email);

  if (evidence.status === "failed") {
    return { type: "PAYMENT_FAILED", isFinancialDebit: false, reason: "Payment declined or failed" };
  }
  if (evidence.status === "refunded") {
    return { type: "REFUND", isFinancialDebit: false, reason: "Refund or charge reversal" };
  }
  if (evidence.status === "cancelled") {
    return { type: "SUBSCRIPTION_CANCELLED", isFinancialDebit: false, reason: "Subscription cancelled" };
  }
  if (evidence.status === "expired") {
    return { type: "SUBSCRIPTION_EXPIRED", isFinancialDebit: false, reason: "Subscription or trial expired" };
  }
  if (evidence.status === "paused") {
    return { type: "SUBSCRIPTION_PAUSED", isFinancialDebit: false, reason: "Subscription paused" };
  }
  if (evidence.status === "trial") {
    return { type: "FREE_TRIAL_STARTED", isFinancialDebit: false, reason: "Free trial activated with no charge" };
  }
  if (evidence.reason === "invoice_unpaid") {
    return { type: "INVOICE_GENERATED", isFinancialDebit: false, reason: "Invoice generated but payment not completed" };
  }
  if (evidence.reason === "unconfirmed_reminder") {
    if (/\b(trial\s+(?:is\s+)?ending|trial\s+ends|free\s+trial\s+(?:will\s+)?expire)\b/i.test(text)) {
      return { type: "FREE_TRIAL_ENDING", isFinancialDebit: false, reason: "Free trial ending reminder" };
    }
    return { type: "UPCOMING_RENEWAL", isFinancialDebit: false, reason: "Upcoming renewal reminder without payment confirmation" };
  }
  if (evidence.status === "completed") {
    if (/\b(trial\s+(?:has\s+)?ended|free\s+trial\s+(?:has\s+)?ended|converted\s+to\s+paid)\b/i.test(text)) {
      return { type: "TRIAL_CONVERTED_TO_PAID", isFinancialDebit: true, reason: "Trial converted and paid charge completed" };
    }
    if (isSubscriptionEmail(email)) {
      return { type: "SUBSCRIPTION_RENEWAL", isFinancialDebit: true, reason: "Confirmed subscription renewal payment" };
    }
    return { type: "SUCCESSFUL_PAYMENT", isFinancialDebit: true, reason: "Confirmed successful payment transaction" };
  }

  return { type: "PROMOTIONAL_OR_UNRELATED", isFinancialDebit: false, reason: evidence.reason || "No confirmed payment evidence" };
}

function detectSubscription(email) {
  const payment = detectPayment(email);
  if (!payment || payment.category !== "SUBSCRIPTION" || payment.payment_status !== "completed") {
    return null;
  }
  return {
    service_name: payment.service_name,
    plan_name: payment.plan_name,
    amount: payment.amount,
    currency: payment.currency,
    billing_cycle: payment.billing_cycle,
    next_billing_date: payment.next_billing_date,
    source_email_id: payment.source_email_id,
  };
}

module.exports = {
  detectPayment,
  detectSubscription,
  classifyEmailEventType,
  evaluatePaymentEvidence,
  normalizeEmailContent,
  isStandardPurchaseEmail,
  extractMerchant,
  extractPlanName,
  extractAmountAndCurrency,
  extractPaymentId,
  isNonSubscriptionEmail,
  isUnconfirmedNotice,
  isFailedOrPendingOrUnconfirmed,
  detectService,
  detectBillingCycle,
  detectSubscriptionStatus,
  isSubscriptionEmail,
};
