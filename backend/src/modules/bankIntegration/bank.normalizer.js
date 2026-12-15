const crypto = require("crypto");
const { normalizeMerchantName } = require("../../utils/merchantNormalizer");
const { safeEncrypt } = require("../../utils/encryption");

const ALLOWED_PAYMENT_RAILS = new Set(["UPI", "NACH", "BBPS", "CARD", "NEFT", "ACH", "IMPS", "OTHER"]);

function hashReference(rawRef = "") {
  const cleaned = String(rawRef || "").trim().toLowerCase();
  if (!cleaned) return null;
  return crypto.createHash("sha256").update(cleaned).digest("hex");
}

function maskUpiVpa(vpa = "") {
  const raw = String(vpa || "").trim().toLowerCase();
  if (!raw || !raw.includes("@")) return null;
  const atIdx = raw.indexOf("@");
  const local = raw.slice(0, atIdx);
  const domain = raw.slice(atIdx);
  if (local.includes("•")) return raw.slice(0, 150);
  if (local.length <= 2) return `${local.charAt(0)}••${domain}`.slice(0, 150);
  if (local.length <= 4) return `${local.charAt(0)}•••${local.slice(-1)}${domain}`.slice(0, 150);
  return `${local.slice(0, 2)}${"•".repeat(Math.min(6, local.length - 3))}${local.slice(-1)}${domain}`.slice(0, 150);
}

function maskUpiReference(rawRef = "") {
  const ref = String(rawRef || "").trim();
  if (!ref) return null;
  if (/^sbx[-_]/i.test(ref)) return ref.slice(0, 120);
  if (ref.startsWith("•")) return ref.slice(0, 120);
  if (ref.length <= 4) return "••••";
  if (ref.length <= 8) return `${"•".repeat(ref.length - 2)}${ref.slice(-2)}`;
  return `${"•".repeat(Math.min(8, ref.length - 4))}${ref.slice(-4)}`.slice(0, 120);
}

function redactBankNarration(narration = "") {
  const text = String(narration || "").trim();
  if (!text) return null;
  return text
    .replace(/\b([a-z0-9._-]{2,64}@[a-z0-9]{2,32})\b/gi, (m) => maskUpiVpa(m) || m)
    .replace(/\b(\d{10,18})\b/g, (digits) => `${"•".repeat(Math.min(8, digits.length - 4))}${digits.slice(-4)}`)
    .replace(/\b((?:UTR|RRN|UPI\s*REF|REF(?:\s*NO)?)[\/\-:\s#]*)([A-Z0-9]{8,24})\b/gi, (_, prefix, id) => {
      return `${prefix}${maskUpiReference(id)}`;
    })
    .slice(0, 255);
}

function extractRebitTransactionDate(rawTxn = {}) {
  const candidates = [
    rawTxn.transactionDate,
    rawTxn.date,
    rawTxn.transactionTimestamp,
    rawTxn.valueDate,
  ];
  for (const cand of candidates) {
    if (!cand) continue;
    const str = String(cand).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
      return str;
    }
    if (/^\d{4}-\d{2}-\d{2}T/.test(str)) {
      if (/[+-]\d{2}:?\d{2}$/.test(str)) {
        return str.slice(0, 10);
      }
      const parsed = new Date(str);
      if (!Number.isNaN(parsed.getTime())) {
        return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(parsed);
      }
    }
    const dmy = str.match(/^(\d{2})[\/\-](\d{2})[\/\-](\d{4})$/);
    if (dmy) {
      return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
    }
  }
  return "";
}

function detectPaymentRail(rawTxn = {}) {
  const explicit = String(rawTxn.paymentRail || rawTxn.payment_rail || rawTxn.mode || "")
    .trim()
    .toUpperCase();
  if (ALLOWED_PAYMENT_RAILS.has(explicit) && explicit !== "OTHER") return explicit;

  const narration = String(rawTxn.narration || rawTxn.description || rawTxn.narrationSummary || "").trim();
  const upperNarr = narration.toUpperCase();
  const combined = `${upperNarr} ${String(rawTxn.merchant || "").toUpperCase()} ${String(rawTxn.categoryHint || "").toUpperCase()}`;

  if (/^(?:UPI|UPIAR|UPIR)[\/\-:\s]|\bUPI(?:AR|R)?\b|@[a-z0-9]{2,}|\b(?:GPAY|GOOGLE\s*PAY|PHONEPE|PAYTM|BHIM)\b/i.test(combined)) {
    return "UPI";
  }
  if (/^NACH[\/\-:\s]|\bE-?NACH\b|\bNACH\b/i.test(combined)) return "NACH";
  if (/^BBPS[\/\-:\s]|\bBBPS\b|BHARAT\s+BILL/i.test(combined)) return "BBPS";
  if (/^CARD[\/\-:\s]|\b(?:DEBIT|CREDIT|VISA|MASTERCARD|RUPAY)\s*CARD\b|\bPOS\b/i.test(combined)) return "CARD";
  if (/^NEFT[\/\-:\s]|\bNEFT\b/i.test(combined)) return "NEFT";
  if (/^IMPS[\/\-:\s]|\bIMPS\b/i.test(combined)) return "IMPS";
  if (/^ACH[\/\-:\s]|\bACH\b/i.test(combined)) return "ACH";

  return "OTHER";
}

function normalizeBankPaymentStatus(rawTxn = {}, direction = "Debit", category = "Other") {
  const explicit = String(rawTxn.paymentStatus || rawTxn.payment_status || rawTxn.status || "")
    .trim()
    .toLowerCase();
  if (["failed", "declined", "bounced", "rejected", "unsuccessful"].includes(explicit)) return "failed";
  if (["pending", "processing", "initiated", "on_hold", "hold"].includes(explicit)) return "pending";
  if (["refunded", "reversed", "reversal", "chargeback", "refund"].includes(explicit)) return "refunded";
  if (["completed", "success", "succeeded", "settled", "posted"].includes(explicit)) return "completed";

  const text = `${rawTxn.narration || ""} ${rawTxn.description || ""} ${rawTxn.narrationSummary || ""}`.toLowerCase();
  if (/\b(failed|declined|bounced|rejected|insufficient\s+(?:funds|balance)|txn\s+failed|timed\s+out)\b/.test(text)) {
    return "failed";
  }
  if (/\b(pending|awaiting\s+settlement|in\s+progress|processing|initiated|on\s+hold)\b/.test(text)) {
    return "pending";
  }
  if (
    /\b(refund|refunded|reversal|reversed|chargeback)\b/.test(text) &&
    (direction === "Credit" || rawTxn.isReversal || category === "Refund/Reversal" || /\b(refund|reversal|chargeback)\b/.test(text))
  ) {
    return "refunded";
  }
  if (direction === "Credit" && (rawTxn.isReversal || category === "Refund/Reversal")) return "refunded";
  return "completed";
}

function parseUpiNarration(narration = "") {
  const text = String(narration || "").trim();
  if (!text) {
    return { isUpi: false, directionHint: null, upiReference: null, upiVpa: null, extractedMerchant: null };
  }

  const isUpi = /^(?:UPI|UPIAR|UPIR|GPAY|PHONEPE|PAYTM|BHIM)[\/\-:\s]|\bUPI(?:AR|R)?\b|@[a-z0-9._-]{2,}/i.test(text);
  const vpaText = text.replace(/^(?:UPI|UPIAR|UPIR|GPAY|PHONEPE|PAYTM|BHIM)[-:\s]+/i, "");
  const vpaMatch = vpaText.match(/(?:^|[\/|\s-])([a-z0-9._-]{2,64}@[a-z0-9]{2,32})\b/i);
  const upiVpa = vpaMatch
    ? vpaMatch[1].replace(/^(?:UPI|UPIAR|UPIR|DR|CR|P2M|P2A)-/i, "").toLowerCase()
    : null;

  let directionHint = null;
  if (/(?:^|[\/\-:\s])(?:DR|DEBIT)(?:[\/\-:\s]|$)/i.test(text)) directionHint = "Debit";
  else if (/(?:^|[\/\-:\s])(?:CR|CREDIT|REFUND|REVERSAL)(?:[\/\-:\s]|$)/i.test(text)) directionHint = "Credit";

  // Extract genuine 12-digit RRN or explicit UTR/RRN/REF token (avoiding picking short merchant tokens)
  let upiReference = null;
  const rrnLabeled = text.match(/\b(?:UTR|RRN|UPI\s*REF|REF(?:\s*NO)?)[\/\-:\s#]*([A-Z0-9]{8,24})\b/i);
  const numeric12 = text.match(/(?:^|[\/\-:\s])(\d{10,16})(?:$|[\/\-:\s])/);
  if (rrnLabeled?.[1] && /\d/.test(rrnLabeled[1])) {
    upiReference = rrnLabeled[1].trim().slice(0, 120);
  } else if (numeric12?.[1]) {
    upiReference = numeric12[1].trim().slice(0, 120);
  }

  const tokens = text
    .split(/[\/|]+|(?:\s+-\s+)|(?<=^(?:UPI|UPIAR|UPIR|GPAY|PHONEPE|PAYTM|BHIM)|(?:^|[\/-])(?:DR|CR|P2M|P2A)|@[a-z0-9]{2,32}|\d{6,})-|-(?=\d{6,}|[a-z0-9._-]+@)/i)
    .map((s) => s.trim())
    .filter(Boolean);

  const noiseToken = /^(?:UPI|UPIAR|UPIR|DR|CR|DEBIT|CREDIT|P2M|P2A|P2P|P2V|NA|NULL|NONE|UNKNOWN|TRANSFER|BY\s+TRANSFER|MONTHLY|YEARLY|ANNUAL|WEEKLY|QUARTERLY|RECURRING|AUTODEBIT|AUTOPAY|AUTO\s*PAY|BILLPAY|PAYMENT|ORDER|TXN|SUCCESS|COMPLETED|FAILED|PENDING|REFUND|REVERSAL|HDFC|HDFCBK|ICICI|AXIS|SBI|SBIN|KOTAK|YESB|UTIB|KKBK|PUNB|CNRB|BARB|IDFB|INDB|BANK|PYTM|PAYTM|GPAY|PHONEPE|BHIM|OKAXIS|OKICICI|OKHDFCBANK|OKSBI|YBL|IBL|AXL|IKWIK)$/i;

  const merchantCandidates = [];
  for (const tok of tokens) {
    if (/^\d{6,20}$/.test(tok)) continue; // numeric RRN / timestamp
    if (/^(?:UTR|RRN|REF)[:\-\s]*[A-Z0-9]+$/i.test(tok)) continue;
    if (/^[a-z0-9._-]+@[a-z0-9]+$/i.test(tok)) continue; // raw VPA (keep as fallback only)
    const cleanTok = tok
      .replace(/\b[a-z0-9._-]{2,64}@[a-z0-9]{2,32}\b/gi, " ")
      .replace(/^(?:BY\s+TRANSFER[-\s]*|TO\s+TRANSFER[-\s]*)/i, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!cleanTok || noiseToken.test(cleanTok)) continue;
    const meaningfulWords = cleanTok
      .split(/\s+/)
      .filter((w) => !noiseToken.test(w) && !/^\d{6,20}$/.test(w));
    if (meaningfulWords.length === 0) continue;
    if (/^(?:[A-Z]{4}0[A-Z0-9]{6}|[A-Z]{2,5}\d{4,})$/i.test(cleanTok)) continue;
    merchantCandidates.push(cleanTok);
  }

  let rawCandidate = merchantCandidates[0] || "";
  let usedVpaFallback = false;
  if (!rawCandidate && upiVpa) {
    const vpaLocal = upiVpa.split("@")[0].trim();
    const cleanedVpaLocal = vpaLocal
      .replace(/[._-]+/g, " ")
      .replace(/\b(?:pay|upi|online|bill)\b/gi, "")
      .trim();
    // Never turn a mobile-number VPA handle into a fabricated merchant name
    if (cleanedVpaLocal && !/^\d{5,}$/.test(cleanedVpaLocal) && cleanedVpaLocal.length >= 3) {
      rawCandidate = cleanedVpaLocal;
      usedVpaFallback = true;
    }
  }

  let extractedMerchant = null;
  if (rawCandidate) {
    const cleanedToken = canonicalBankMerchantToken(rawCandidate);
    extractedMerchant =
      cleanedToken && cleanedToken !== "unknown"
        ? toDisplayMerchant(cleanedToken).slice(0, 120)
        : rawCandidate.slice(0, 120);
  }

  return {
    isUpi,
    directionHint,
    upiReference,
    upiVpa,
    extractedMerchant,
    usedVpaFallback,
  };
}

function extractBankReference(rawTxn = {}) {
  const explicitRef = String(rawTxn.upiReference || rawTxn.upi_reference || rawTxn.utr || rawTxn.reference || "").trim();
  if (explicitRef) return explicitRef.slice(0, 120);

  const narr = String(rawTxn.narration || rawTxn.description || rawTxn.narrationSummary || "");
  const parsed = parseUpiNarration(narr);
  if (parsed.upiReference) return parsed.upiReference;

  const numericRef = narr.match(/(?:UPI|UTR|RRN|IMPS|NEFT)[\/\-:\s]+(?:DR|CR)?[\/\-:\s]*([0-9][0-9A-Z]{7,23})/i);
  if (numericRef?.[1]) return numericRef[1].slice(0, 120);

  const fallbackId = rawTxn.externalTransactionId || rawTxn.transactionId || rawTxn.txnId;
  return fallbackId ? String(fallbackId).trim().slice(0, 120) : null;
}

function normalizeDirection(rawDirection, rawTypeOrNarration = "") {
  const dir = String(rawDirection || "").trim().toLowerCase();
  if (dir === "credit" || dir === "cr") return "Credit";
  if (dir === "debit" || dir === "dr") return "Debit";

  const hint = String(rawTypeOrNarration || "").toLowerCase();
  if (/\b(credit|credited|refund|reversal|reversed)\b/.test(hint)) {
    return "Credit";
  }
  return "Debit";
}

function classifyBankCategory(rawTxn = {}, normalizedMerchant = "", direction = "Debit") {
  const hint = `${rawTxn.categoryHint || ""} ${rawTxn.narration || ""} ${rawTxn.merchant || ""} ${normalizedMerchant}`.toLowerCase();

  if (rawTxn.isReversal || /\b(refund|reversal|reversed|chargeback)\b/.test(hint) || direction === "Credit") {
    return direction === "Credit" && /\b(refund|reversal|reversed|chargeback)\b/.test(hint)
      ? "Refund/Reversal"
      : direction === "Credit"
        ? "Credit"
        : "Other";
  }
  if (rawTxn.categoryHint === "Loan/EMI" || /\b(emi|loan|nach|mortgage)\b/.test(hint)) {
    return "Loan/EMI";
  }
  if (
    rawTxn.categoryHint === "Insurance" ||
    /\b(insurance|lic|policy|acko|hdfc ergo|icici lombard|term plan|health cover)\b/.test(hint)
  ) {
    return "Insurance";
  }
  if (
    rawTxn.categoryHint === "Subscription" ||
    /\b(netflix|spotify|youtube|google play|openai|chatgpt|claude|amazon prime|hotstar|apple|adobe|canva|notion|cursor)\b/.test(
      hint
    )
  ) {
    return "Subscription";
  }
  if (
    rawTxn.categoryHint === "Utility/Bill" ||
    /\b(electricity|water|broadband|fiber|jiofiber|airtel|postpaid|gas|utility)\b/.test(hint)
  ) {
    return "Utility/Bill";
  }
  return "Other";
}

function buildTransactionHash({
  userId,
  accountId,
  externalTransactionId,
  transactionDate,
  amount,
  currency,
  direction,
}) {
  const payload = [
    String(userId),
    String(accountId),
    String(externalTransactionId || ""),
    String(transactionDate || ""),
    Number(amount || 0).toFixed(2),
    String(currency || "INR").toUpperCase(),
    String(direction || "Debit"),
  ].join("|");
  return crypto.createHash("sha256").update(payload).digest("hex");
}

function canonicalBankMerchantToken(rawName = "") {
  const preCleaned = String(rawName || "")
    .replace(/\*billing|\bbilling\b|\bmonthly\b|\brecurring\b|\bbillpay\b/gi, " ")
    .replace(/^\s*google\s+(?=youtube\s+premium\b)/i, "")
    .trim();
  const base = normalizeMerchantName(preCleaned);
  if (base === "tata power electricity bill" || base === "tata power electricity") {
    return "tata power electricity";
  }
  return base;
}

function toDisplayMerchant(normalized) {
  if (!normalized || normalized === "unknown") return "Unknown";
  const upperAcronyms = new Set(["emi", "upi", "bkc", "ikea", "hdfc", "icici", "bbps"]);
  return normalized
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      if (upperAcronyms.has(word.toLowerCase())) return word.toUpperCase();
      if (word === "youtube") return "YouTube";
      if (word === "jiofiber") return "JioFiber";
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}

function normalizeBankTransaction(rawTxn, { userId, environment = "sandbox", sourceOverride = null }) {
  if (!rawTxn || !userId || !rawTxn.accountId) return null;

  const amount = Number(rawTxn.amount);
  if (Number.isNaN(amount) || amount <= 0) return null;

  const narrationText = String(rawTxn.narration || rawTxn.description || rawTxn.narrationSummary || "").trim();
  const paymentRail = detectPaymentRail(rawTxn);
  const parsedUpi = paymentRail === "UPI" ? parseUpiNarration(narrationText) : null;

  const rawMerchantInput = String(rawTxn.merchant || "").trim();
  const isAmbiguousInputMerchant =
    !rawMerchantInput ||
    /^(?:unknown|unknown\s+merchant|na|null|none|upi|payment|transfer|other|misc)$/i.test(rawMerchantInput) ||
    /^(?:UPI|UPIAR|UPIR)[\/\-:\s]/i.test(rawMerchantInput) ||
    /@[a-z0-9]{2,}/i.test(rawMerchantInput) ||
    /^\d{5,}$/.test(rawMerchantInput);

  const shouldUseParsedUpiMerchant = Boolean(parsedUpi?.extractedMerchant) && isAmbiguousInputMerchant;

  let displayMerchant = "Unknown Merchant";
  let merchantNeedsReview = false;
  let extractionConfidence = 85;
  let normalizedToken = "unknown";

  if (shouldUseParsedUpiMerchant) {
    normalizedToken = canonicalBankMerchantToken(parsedUpi.extractedMerchant);
    displayMerchant =
      normalizedToken && normalizedToken !== "unknown"
        ? toDisplayMerchant(normalizedToken)
        : parsedUpi.extractedMerchant.slice(0, 120);
    const looksBrandKnown = classifyBankCategory({ ...rawTxn, merchant: displayMerchant }, normalizedToken, "Debit") !== "Other";
    if (parsedUpi.usedVpaFallback && !looksBrandKnown) {
      merchantNeedsReview = !/[a-z]{3,}/i.test(displayMerchant);
      extractionConfidence = merchantNeedsReview ? 45 : 68;
    } else {
      extractionConfidence = 90;
    }
  } else if (!isAmbiguousInputMerchant) {
    normalizedToken = canonicalBankMerchantToken(rawMerchantInput);
    displayMerchant =
      normalizedToken && normalizedToken !== "unknown"
        ? toDisplayMerchant(normalizedToken)
        : rawMerchantInput.slice(0, 120);
    extractionConfidence = 92;
  } else if (paymentRail !== "UPI" && narrationText) {
    // Attempt non-UPI structured token extraction (e.g. BBPS/NACH/NEFT narrations), otherwise mark for review
    const cleanedNarrTok = narrationText
      .replace(/^(?:NEFT|IMPS|NACH|BBPS|ACH|CARD)[\/\-:\s]+(?:DR|CR)?[\/\-:\s]*/i, "")
      .split(/[\/|]/)[0]
      .trim();
    if (cleanedNarrTok && /[a-z]{3,}/i.test(cleanedNarrTok) && !/^(?:UNKNOWN|NA|NULL|TRANSFER|PAYMENT)$/i.test(cleanedNarrTok)) {
      normalizedToken = canonicalBankMerchantToken(cleanedNarrTok);
      displayMerchant =
        normalizedToken && normalizedToken !== "unknown"
          ? toDisplayMerchant(normalizedToken)
          : cleanedNarrTok.slice(0, 120);
      extractionConfidence = 75;
    } else {
      displayMerchant = "Unknown Merchant";
      normalizedToken = "unknown";
      merchantNeedsReview = true;
      extractionConfidence = 35;
    }
  } else {
    displayMerchant = "Unknown Merchant";
    normalizedToken = "unknown";
    merchantNeedsReview = true;
    extractionConfidence = 35;
  }

  const currency = String(rawTxn.currency || "INR").toUpperCase().slice(0, 10);
  const direction = normalizeDirection(rawTxn.direction || rawTxn.type, parsedUpi?.directionHint || narrationText);
  const transactionDate = extractRebitTransactionDate(rawTxn);

  if (!/^\d{4}-\d{2}-\d{2}$/.test(transactionDate)) return null;

  const externalTransactionId = String(
    rawTxn.externalTransactionId || rawTxn.transactionId || rawTxn.txnId || `${transactionDate}_${displayMerchant}_${amount.toFixed(2)}`
  )
    .trim()
    .slice(0, 191);

  const category = merchantNeedsReview
    ? (direction === "Credit"
        ? (/\b(refund|reversal|reversed|chargeback)\b/i.test(narrationText) ? "Refund/Reversal" : "Credit")
        : "Other")
    : classifyBankCategory({ ...rawTxn, merchant: displayMerchant }, normalizedToken, direction);
  const paymentStatus = normalizeBankPaymentStatus(rawTxn, direction, category);
  const rawUpiReference = paymentRail === "UPI"
    ? (parsedUpi?.upiReference || extractBankReference({ ...rawTxn, externalTransactionId }))
    : null;
  const rawUpiVpa = paymentRail === "UPI"
    ? (rawTxn.upiVpa || rawTxn.upi_vpa || parsedUpi?.upiVpa || null)
    : null;
  const upiReference = rawUpiReference ? maskUpiReference(rawUpiReference) : null;
  const upiReferenceHash = rawUpiReference ? hashReference(rawUpiReference) : null;
  const upiReferenceEncrypted = rawUpiReference ? safeEncrypt(String(rawUpiReference)) : null;
  const upiVpa = rawUpiVpa ? maskUpiVpa(rawUpiVpa) : null;
  const upiVpaEncrypted = rawUpiVpa ? safeEncrypt(String(rawUpiVpa)) : null;
  const narrationSummary = narrationText ? redactBankNarration(narrationText) : null;
  const narrationSummaryEncrypted = narrationText ? safeEncrypt(narrationText) : null;

  const transactionHash = buildTransactionHash({
    userId,
    accountId: rawTxn.accountId,
    externalTransactionId,
    transactionDate,
    amount,
    currency,
    direction,
  });

  return {
    userId,
    accountId: rawTxn.accountId,
    externalTransactionId,
    merchant: displayMerchant.slice(0, 191),
    merchantNeedsReview,
    extractionConfidence,
    amount: Math.round((amount + Number.EPSILON) * 100) / 100,
    currency,
    transactionDate,
    direction,
    category,
    paymentRail,
    paymentStatus,
    upiReference,
    upiReferenceHash,
    upiReferenceEncrypted,
    upiVpa,
    upiVpaEncrypted,
    narrationSummary,
    narrationSummaryEncrypted,
    transactionHash,
    source: sourceOverride ? String(sourceOverride).slice(0, 24) : "Bank",
    environment: environment === "live" ? "live" : "sandbox",
  };
}

/**
 * Maps an authorized ReBIT DEPOSIT v2.0.0 transaction payload directly into
 * SubSense AI's canonical bank transaction format via normalizeBankTransaction.
 */
function mapRebitDepositTransaction(rebitTxn = {}, context = {}) {
  if (!rebitTxn || typeof rebitTxn !== "object") return null;
  const canonicalInput = {
    accountId: rebitTxn.accountId || context.accountId,
    externalAccountId: rebitTxn.externalAccountId || context.externalAccountId || null,
    txnId: rebitTxn.txnId || rebitTxn.transactionId || rebitTxn.externalTransactionId || null,
    reference: rebitTxn.reference || rebitTxn.upiReference || null,
    mode: rebitTxn.mode || null,
    type: rebitTxn.type || null,
    narration: rebitTxn.narration || rebitTxn.description || "",
    amount: rebitTxn.amount,
    currency: rebitTxn.currency || "INR",
    transactionTimestamp: rebitTxn.transactionTimestamp || null,
    valueDate: rebitTxn.valueDate || null,
    transactionDate: rebitTxn.transactionDate || rebitTxn.date || null,
    status: rebitTxn.status || rebitTxn.paymentStatus || null,
    merchant: rebitTxn.merchant || null,
    upiVpa: rebitTxn.upiVpa || rebitTxn.upi_vpa || null,
  };
  return normalizeBankTransaction(canonicalInput, context);
}

module.exports = {
  ALLOWED_PAYMENT_RAILS,
  extractRebitTransactionDate,
  detectPaymentRail,
  parseUpiNarration,
  normalizeBankPaymentStatus,
  extractBankReference,
  hashReference,
  maskUpiVpa,
  maskUpiReference,
  redactBankNarration,
  normalizeDirection,
  classifyBankCategory,
  buildTransactionHash,
  normalizeBankTransaction,
  mapRebitDepositTransaction,
};
