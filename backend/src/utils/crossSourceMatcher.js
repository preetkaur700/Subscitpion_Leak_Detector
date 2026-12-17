/**
 * Cross-Source Subscription Matching Engine
 *
 * Evaluates whether two subscription records (e.g. one from Gmail and one entered manually,
 * or one from Google Play) may represent the same underlying subscription.
 *
 * Grounded strictly in factual database fields:
 * - user_id
 * - normalized_merchant
 * - currency
 * - amount
 * - billing_cycle
 * - next_billing_date
 * - source
 *
 * Generates an evidence-backed match confidence score (0-95%) WITHOUT destroying
 * or altering the original source provenance.
 */

const crypto = require("crypto");
const { normalizeMerchantName } = require("./merchantNormalizer");
const { formatCalendarDate } = require("./dateUtils");

const DEFAULT_TRANSACTION_MATCH_RULES = {
  strongThreshold: 80,
  possibleThreshold: 60,
  dateWindowDays: 1,
  maxAllowedDateGapDays: 1,
  amountTolerancePct: 5,
};

function parseMetaObject(val) {
  if (!val) return {};
  if (typeof val === "object" && !Array.isArray(val)) return val;
  try {
    const parsed = JSON.parse(val);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Extracts a genuine external payment/UPI/UTR reference ID,
 * ignoring synthetic internal IDs like `sms_<hash>`, `gmail_<id>`, `rcpt_<id>`.
 */
function extractExternalRef(record = {}) {
  const meta = parseMetaObject(record.metadata);
  const candidates = [
    record.upi_reference,
    meta.upi_reference,
    record.transaction_reference,
    meta.transaction_reference,
    record.transaction_id,
    record.payment_id,
  ];
  for (const raw of candidates) {
    const ref = raw ? String(raw).trim() : "";
    if (!ref) continue;
    if (/^(sms|gmail|rcpt|manual|sub|sbx)[-_]/i.test(ref)) continue;
    return ref.toLowerCase();
  }
  return null;
}

function inferDirection(record = {}) {
  const dir = String(record.transaction_direction || "").toUpperCase().trim();
  if (["DEBIT", "CREDIT", "REFUND", "FAILED", "PENDING", "REVERSAL"].includes(dir)) {
    return dir;
  }
  const cat = String(record.category || "").toUpperCase().trim();
  if (cat === "CREDIT") return "CREDIT";
  if (cat === "REVERSAL") return "REVERSAL";
  if (cat === "REFUND" || cat === "REFUNDED") return "REFUND";
  if (cat === "FAILED") return "FAILED";
  if (cat === "PENDING") return "PENDING";
  const ps = String(record.payment_status || record.status || "").toLowerCase().trim();
  if (ps === "failed") return "FAILED";
  if (ps === "pending") return "PENDING";
  if (ps === "refunded") return "REFUND";
  if (ps === "completed" || ps === "successful") return "DEBIT";
  return "UNKNOWN";
}

/**
 * Evaluates whether two payment transactions (e.g., Gmail + SMS) represent the same real-world transaction.
 */
function evaluateTransactionMatch(txA, txB, customRules = {}) {
  if (!txA || !txB) {
    return { is_match: false, match_level: "none", confidence: 0, reasons: ["Invalid transaction record."] };
  }

  if (txA.user_id && txB.user_id && String(txA.user_id) !== String(txB.user_id)) {
    return { is_match: false, match_level: "none", confidence: 0, reasons: ["Transactions belong to different users."] };
  }

  if (txA.id && txB.id && txA.id === txB.id) {
    return { is_match: true, match_level: "strong", confidence: 100, reasons: ["Same exact database record."] };
  }

  const rules = { ...DEFAULT_TRANSACTION_MATCH_RULES, ...customRules };
  const reasons = [];
  let score = 0;

  // 1. Direction compatibility (never merge a DEBIT with a CREDIT/REFUND/REVERSAL/FAILED)
  const dirA = inferDirection(txA);
  const dirB = inferDirection(txB);
  if (dirA !== "UNKNOWN" && dirB !== "UNKNOWN" && dirA !== dirB) {
    return {
      is_match: false,
      match_level: "none",
      confidence: 0,
      reasons: [`Transaction direction mismatch (${dirA} vs ${dirB}).`],
    };
  }

  // 2. External Transaction / Bank / UPI Reference ID (or cryptographic SHA-256 hash) check
  const refA = extractExternalRef(txA);
  const refB = extractExternalRef(txB);
  const hashA = txA.upi_reference_hash || txA._upi_reference_hash || (refA && !refA.includes("•") ? crypto.createHash("sha256").update(refA).digest("hex") : null);
  const hashB = txB.upi_reference_hash || txB._upi_reference_hash || (refB && !refB.includes("•") ? crypto.createHash("sha256").update(refB).digest("hex") : null);
  let hasExactRefMatch = false;

  if ((hashA && hashB && hashA === hashB) || (refA && refB && refA === refB)) {
    hasExactRefMatch = true;
    score += 55;
    reasons.push(`External transaction reference ID matches (${refA || refB || "sha256"}).`);
  } else if (refA && refB) {
    // Two different real UTR / bank ref IDs on the same day with identical amount are TWO separate payments!
    return {
      is_match: false,
      match_level: "none",
      confidence: 0,
      reasons: [`Distinct transaction reference IDs (${refA} vs ${refB}) indicate separate payments.`],
    };
  }

  // 3. Normalized Merchant check
  const merchantA = txA.normalized_merchant || normalizeMerchantName(txA.service_name || txA.merchant_name || "");
  const merchantB = txB.normalized_merchant || normalizeMerchantName(txB.service_name || txB.merchant_name || "");
  let merchantMatched = false;

  if (merchantA && merchantB && merchantA !== "unknown" && merchantB !== "unknown") {
    if (merchantA === merchantB) {
      merchantMatched = true;
      score += 35;
      reasons.push(`Normalized merchant matches ("${merchantA}").`);
    } else {
      const sim = tokenSimilarity(merchantA, merchantB);
      const brandA = merchantA.split(/\s+/)[0];
      const brandB = merchantB.split(/\s+/)[0];
      if (sim >= 0.5 || merchantA.includes(merchantB) || merchantB.includes(merchantA) || (brandA && brandA === brandB)) {
        merchantMatched = true;
        score += 25;
        reasons.push(`Related merchant names ("${merchantA}" / "${merchantB}").`);
      } else if (!hasExactRefMatch) {
        return {
          is_match: false,
          match_level: "none",
          confidence: 0,
          reasons: [`Different merchants ("${merchantA}" vs "${merchantB}") — same amount alone is insufficient.`],
        };
      }
    }
  } else if (!hasExactRefMatch) {
    return {
      is_match: false,
      match_level: "none",
      confidence: 0,
      reasons: ["Insufficient merchant and reference evidence to confirm a match."],
    };
  }

  // 4. Amount & Currency check
  const amtA = Number(txA.amount) || 0;
  const amtB = Number(txB.amount) || 0;
  const currA = String(txA.currency || "INR").toUpperCase();
  const currB = String(txB.currency || "INR").toUpperCase();

  if (currA !== currB) {
    return {
      is_match: false,
      match_level: "none",
      confidence: 0,
      reasons: [`Currency mismatch (${currA} vs ${currB}).`],
    };
  }

  if (amtA > 0 && amtB > 0) {
    const diff = Math.abs(amtA - amtB);
    const pctDiff = (diff / Math.max(amtA, amtB)) * 100;
    if (diff <= 0.05) {
      score += 30;
      reasons.push(`Exact amount & currency (${currA} ${amtA.toFixed(2)}).`);
    } else if (pctDiff <= rules.amountTolerancePct) {
      score += 18;
      reasons.push(`Amount within ${rules.amountTolerancePct}% tolerance (${currA} ${amtA} vs ${amtB}).`);
    } else if (!hasExactRefMatch) {
      return {
        is_match: false,
        match_level: "none",
        confidence: 0,
        reasons: [`Amounts differ (${currA} ${amtA} vs ${amtB}).`],
      };
    }
  }

  // 5. Transaction Date proximity
  const dayA = formatCalendarDate(txA.payment_date || txA.transaction_date, true);
  const dayB = formatCalendarDate(txB.payment_date || txB.transaction_date, true);
  const bothRecurring =
    (txA.payment_type === "subscription" || txA.is_potential_recurring) &&
    (txB.payment_type === "subscription" || txB.is_potential_recurring);
  const effectiveDateWindow = bothRecurring ? Math.max(rules.dateWindowDays, 2) : rules.dateWindowDays;
  const effectiveMaxGap = bothRecurring ? Math.max(rules.maxAllowedDateGapDays, 2) : rules.maxAllowedDateGapDays;

  if (dayA && dayB) {
    const d1 = new Date(`${dayA}T00:00:00Z`);
    const d2 = new Date(`${dayB}T00:00:00Z`);
    const daysGap = Math.abs(Math.round((d1.getTime() - d2.getTime()) / 86400000));
    if (daysGap === 0) {
      score += 20;
      reasons.push(`Same transaction date (${dayA}).`);
    } else if (daysGap <= effectiveDateWindow) {
      score += 15;
      reasons.push(`Transaction dates within ${daysGap} day(s) (${dayA} vs ${dayB}).`);
    } else if (daysGap <= effectiveMaxGap) {
      score += 5;
      reasons.push(`Transaction dates within ${daysGap} days.`);
    } else if (!hasExactRefMatch) {
      return {
        is_match: false,
        match_level: "none",
        confidence: 0,
        reasons: [`Dates are ${daysGap} days apart (${dayA} vs ${dayB}).`],
      };
    }
  }

  // 6. Payment method / Account last-4 comparison (conflict rejects auto-match unless exact ref ID matches)
  const metaA = parseMetaObject(txA.metadata);
  const metaB = parseMetaObject(txB.metadata);
  const last4A = txA.account_last4 || metaA.account_last4 || null;
  const last4B = txB.account_last4 || metaB.account_last4 || null;
  if (last4A && last4B) {
    if (String(last4A) === String(last4B)) {
      score += 10;
      reasons.push(`Matching account ending in ••••${last4A}.`);
    } else if (!hasExactRefMatch) {
      return {
        is_match: false,
        match_level: "none",
        auto_merge_safe: false,
        confidence: 0,
        reasons: [`Different card/account last-4 digits (••••${last4A} vs ••••${last4B}).`],
      };
    }
  }

  // Cross-source timing vs same-source timing check:
  // Two same-source transactions without an exact ref ID on different days are distinct charges!
  const sourceA = String(txA.source || "").toLowerCase();
  const sourceB = String(txB.source || "").toLowerCase();
  if (sourceA && sourceB && sourceA === sourceB && dayA && dayB && dayA !== dayB && !hasExactRefMatch) {
    return {
      is_match: false,
      match_level: "none",
      auto_merge_safe: false,
      confidence: 0,
      reasons: [`Same-source transactions on different dates (${dayA} vs ${dayB}) are separate payments.`],
    };
  }

  if (!merchantMatched && !hasExactRefMatch) {
    return {
      is_match: false,
      match_level: "none",
      auto_merge_safe: false,
      confidence: 0,
      reasons: ["Same amount alone without merchant or reference match is insufficient."],
    };
  }

  const confidence = Math.max(0, Math.min(98, score));
  const match_level =
    confidence >= rules.strongThreshold
      ? "strong"
      : confidence >= rules.possibleThreshold
      ? "possible"
      : "none";

  return {
    is_match: match_level !== "none",
    match_level,
    auto_merge_safe: match_level === "strong",
    confidence,
    has_reference_match: hasExactRefMatch,
    reasons,
  };
}

/**
 * Calculates token-based Jaccard similarity between two normalized strings.
 */
function tokenSimilarity(str1 = "", str2 = "") {
  const tokens1 = new Set(str1.toLowerCase().split(/\s+/).filter(Boolean));
  const tokens2 = new Set(str2.toLowerCase().split(/\s+/).filter(Boolean));

  if (!tokens1.size || !tokens2.size) return 0;

  let intersection = 0;
  for (const token of tokens1) {
    if (tokens2.has(token)) intersection++;
  }

  const union = new Set([...tokens1, ...tokens2]).size;
  return union > 0 ? intersection / union : 0;
}

/**
 * Evaluates whether two records may represent the same subscription.
 *
 * @param {object} recordA - First subscription record
 * @param {object} recordB - Second subscription record
 * @returns {object} Match evaluation result
 */
function evaluateCrossSourceMatch(recordA, recordB) {
  if (!recordA || !recordB) {
    return { is_match: false, confidence: 0, reasons: ["Invalid record data."] };
  }

  // Cross-tenant protection: subscriptions from different users can NEVER match
  if (recordA.user_id !== recordB.user_id) {
    return { is_match: false, confidence: 0, reasons: ["Records belong to different users."] };
  }

  // Same record comparison
  if (recordA.id && recordB.id && recordA.id === recordB.id) {
    return { is_match: true, confidence: 100, reasons: ["Same exact record."] };
  }

  const metaA = parseMetaObject(recordA.metadata);
  const metaB = parseMetaObject(recordB.metadata);
  const providerA = String(recordA.provider_subscription_id || "").trim();
  const providerB = String(recordB.provider_subscription_id || "").trim();
  if (providerA && providerB && providerA !== providerB) {
    return { is_match: false, confidence: 0, reasons: ["Different provider subscription IDs identify separate subscriptions."] };
  }
  const planA = String(recordA.plan_name || metaA.plan_name || "").trim().toLowerCase();
  const planB = String(recordB.plan_name || metaB.plan_name || "").trim().toLowerCase();
  if (planA && planB && planA !== planB) {
    return { is_match: false, confidence: 0, reasons: ["Different plan names identify separate subscriptions."] };
  }
  const productA = String(recordA.product_name || metaA.product_name || "").trim().toLowerCase();
  const productB = String(recordB.product_name || metaB.product_name || "").trim().toLowerCase();
  if (productA && productB && productA !== productB) {
    return { is_match: false, confidence: 0, reasons: ["Different product names identify separate subscriptions."] };
  }

  const reasons = [];
  let score = 0;

  // -------------------------------------------------------------
  // 1. Merchant Comparison (Max 40 points)
  // -------------------------------------------------------------
  const merchantA = recordA.normalized_merchant || normalizeMerchantName(recordA.service_name);
  const merchantB = recordB.normalized_merchant || normalizeMerchantName(recordB.service_name);

  const tokensA = merchantA.split(/\s+/).filter(Boolean);
  const tokensB = merchantB.split(/\s+/).filter(Boolean);
  const brandRootA = tokensA[0] || "";
  const brandRootB = tokensB[0] || "";

  if (merchantA === merchantB && merchantA !== "unknown") {
    score += 40;
    reasons.push(`Normalized merchant matches exactly ("${merchantA}").`);
  } else {
    const sim = tokenSimilarity(merchantA, merchantB);
    const sharesRootBrand = brandRootA && brandRootB && brandRootA === brandRootB && brandRootA !== "unknown";

    if (sim >= 0.5) {
      const pts = Math.round(sim * 35);
      score += pts;
      reasons.push(`High merchant token similarity (${Math.round(sim * 100)}%) between "${merchantA}" and "${merchantB}".`);
    } else if (merchantA.includes(merchantB) || merchantB.includes(merchantA)) {
      score += 30;
      reasons.push(`Merchant names have a direct substring match ("${merchantA}" / "${merchantB}").`);
    } else if (sharesRootBrand) {
      score += 25;
      reasons.push(`Shared root brand token ("${brandRootA}") between "${merchantA}" and "${merchantB}".`);
    } else {
      // Completely different merchants cannot be the same subscription
      return {
        is_match: false,
        confidence: 0,
        merchant_similarity: 0,
        reasons: [`Different merchants: "${merchantA}" vs "${merchantB}".`],
      };
    }
  }

  // -------------------------------------------------------------
  // 2. Amount & Currency Comparison (Max 30 points)
  // -------------------------------------------------------------
  const amountA = Number(recordA.amount) || 0;
  const amountB = Number(recordB.amount) || 0;
  const currA = String(recordA.currency || "INR").toUpperCase();
  const currB = String(recordB.currency || "INR").toUpperCase();

  if (currA === currB && amountA > 0 && amountB > 0) {
    const diff = Math.abs(amountA - amountB);
    const maxAmt = Math.max(amountA, amountB);
    const pctDiff = maxAmt > 0 ? (diff / maxAmt) * 100 : 0;

    if (diff === 0) {
      score += 30;
      reasons.push(`Identical amount and currency (${currA} ${amountA.toFixed(2)}).`);
    } else if (pctDiff <= 5) {
      score += 20;
      reasons.push(`Amounts are within 5% variance (${currA} ${amountA} vs ${amountB}, likely tax/fee adjustments).`);
    } else if (pctDiff <= 15) {
      score += 10;
      reasons.push(`Amounts are within 15% variance (${currA} ${amountA} vs ${amountB}).`);
    } else {
      reasons.push(`Different amounts (${currA} ${amountA} vs ${currB} ${amountB}).`);
    }
  } else if (currA !== currB) {
    reasons.push(`Different billed currencies (${currA} vs ${currB}).`);
  }

  // -------------------------------------------------------------
  // 3. Billing Cycle Comparison (Max 15 points)
  // -------------------------------------------------------------
  const cycleA = String(recordA.billing_cycle || "").toLowerCase();
  const cycleB = String(recordB.billing_cycle || "").toLowerCase();

  if (cycleA && cycleB && cycleA === cycleB) {
    score += 15;
    reasons.push(`Identical billing cadence (${cycleA}).`);
  } else if (!cycleA || !cycleB || cycleA === "unknown" || cycleB === "unknown") {
    score += 5;
    reasons.push("One billing cycle is unspecified.");
  } else {
    score -= 10; // Penalty: one is monthly and other is yearly suggests different plans
    reasons.push(`Conflicting billing cadence (${cycleA} vs ${cycleB}).`);
  }

  // -------------------------------------------------------------
  // 4. Renewal Date Alignment (Max 15 points)
  // -------------------------------------------------------------
  if (recordA.next_billing_date && recordB.next_billing_date) {
    const dateA = new Date(recordA.next_billing_date);
    const dateB = new Date(recordB.next_billing_date);

    if (!isNaN(dateA.getTime()) && !isNaN(dateB.getTime())) {
      const daysDiff = Math.abs((dateA - dateB) / 86400000);
      if (daysDiff <= 3) {
        score += 15;
        reasons.push(`Renewal dates closely align within ${Math.round(daysDiff)} days.`);
      } else if (daysDiff <= 7) {
        score += 10;
        reasons.push(`Renewal dates align within 1 week (${Math.round(daysDiff)} days).`);
      } else if (daysDiff <= 15) {
        score += 5;
        reasons.push(`Renewal dates align within 2 weeks.`);
      }
    }
  } else {
    score += 5; // Neutral if dates are not detected
  }

  // Same merchant + cycle is not enough when the source records are otherwise
  // weakly identified. Require price alignment or corroborating renewal dates.
  if (currA !== currB || (amountA > 0 && amountB > 0 && Math.abs(amountA - amountB) / Math.max(amountA, amountB) > 0.15)) {
    const hasSharedProvider = providerA && providerA === providerB;
    if (!hasSharedProvider) {
      return { is_match: false, confidence: 0, reasons: [...reasons, "Price or currency differs beyond safe cross-source matching tolerance."] };
    }
  }

  const confidence = Math.max(0, Math.min(95, score));
  const isMatch = confidence >= 65;

  return {
    is_match: isMatch,
    confidence,
    source_a: recordA.source || "unknown",
    source_id_a: recordA.source_id || recordA.id,
    source_b: recordB.source || "unknown",
    source_id_b: recordB.source_id || recordB.id,
    reasons,
    suggested_action: isMatch
      ? confidence >= 85
        ? "link_as_same_subscription"
        : "review_manually"
      : "keep_separate",
  };
}

/**
 * Scans a list of user subscriptions and finds potential cross-source duplicate candidates.
 *
 * @param {Array<object>} subscriptions - Subscriptions belonging to ONE authenticated user
 * @returns {Array<object>} List of candidate match pairs
 */
function findCrossSourceCandidates(subscriptions = []) {
  const matches = [];

  for (let i = 0; i < subscriptions.length; i++) {
    for (let j = i + 1; j < subscriptions.length; j++) {
      const subA = subscriptions[i];
      const subB = subscriptions[j];

      // Only compare cross-source records (e.g. gmail vs manual, or google_play vs gmail)
      if (subA.source !== subB.source) {
        const evalResult = evaluateCrossSourceMatch(subA, subB);
        if (evalResult.is_match) {
          matches.push({
            subscription_a: {
              id: subA.id,
              service_name: subA.service_name,
              source: subA.source,
              amount: subA.amount,
              currency: subA.currency,
            },
            subscription_b: {
              id: subB.id,
              service_name: subB.service_name,
              source: subB.source,
              amount: subB.amount,
              currency: subB.currency,
            },
            ...evalResult,
          });
        }
      }
    }
  }

  return matches;
}

module.exports = {
  DEFAULT_TRANSACTION_MATCH_RULES,
  evaluateCrossSourceMatch,
  findCrossSourceCandidates,
  evaluateTransactionMatch,
  extractExternalRef,
};
