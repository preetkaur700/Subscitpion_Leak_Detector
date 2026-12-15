const crypto = require("crypto");
const { formatCalendarDate } = require("./dateUtils");

const LEGAL_NAME_SUFFIXES = /\b(private\s+limited|pvt\.?\s*ltd\.?|limited|ltd\.?)\b/gi;

function canonicalServiceName(serviceName = "") {
  return String(serviceName)
    .replace(LEGAL_NAME_SUFFIXES, "")
    .replace(/[^a-z0-9]+/gi, " ")
    .trim()
    .toLowerCase();
}

function getPaymentDayKey(payment) {
  const raw = payment.payment_date || payment.created_at;
  return formatCalendarDate(raw, true) || String(raw ?? "").slice(0, 10);
}

function sourceFamily(source = "") {
  const s = String(source || "unknown").toLowerCase().trim();
  if (s.startsWith("gmail")) return "gmail";
  if (s === "bank_sandbox" || s === "bank" || s.startsWith("aa_")) return "bank";
  if (s === "manual") return "manual";
  if (s === "sms") return "sms";
  if (s === "receipt") return "receipt";
  return s || "unknown";
}

function getRefHashes(payment = {}) {
  const hashes = new Set();
  const explicitHash = payment._upi_reference_hash || payment.upi_reference_hash || payment.metadata?._upi_reference_hash;
  if (explicitHash && /^[0-9a-f]{64}$/i.test(String(explicitHash))) {
    hashes.add(String(explicitHash).toLowerCase());
  }
  const candidates = [
    payment.upi_reference,
    payment.metadata?.upi_reference,
    payment.transaction_reference,
    payment.metadata?.transaction_reference,
    payment.payment_id,
  ];
  for (const raw of candidates) {
    const ref = raw ? String(raw).trim() : "";
    if (!ref || ref.includes("•")) continue;
    if (/^(sms|gmail|rcpt|manual|sub|sbx)[-_]/i.test(ref)) continue;
    hashes.add(crypto.createHash("sha256").update(ref.toLowerCase()).digest("hex"));
  }
  return hashes;
}

function getGenuineCrossSourceRef(payment = {}) {
  const candidates = [
    payment.upi_reference,
    payment.metadata?.upi_reference,
    payment.transaction_reference,
    payment.metadata?.transaction_reference,
    payment.payment_id,
  ];
  for (const raw of candidates) {
    const ref = raw ? String(raw).trim() : "";
    if (!ref) continue;
    if (/^(sms|gmail|rcpt|manual|sub|sbx)[-_]/i.test(ref)) continue;
    return ref.toLowerCase();
  }
  return null;
}

function normalizedDirectionOf(payment = {}) {
  const dir = String(payment.transaction_direction || payment.metadata?.direction || "").toUpperCase().trim();
  if (dir === "CREDIT" || dir === "CR") return "CREDIT";
  if (dir === "DEBIT" || dir === "DR") return "DEBIT";
  const status = String(payment.payment_status || "").toLowerCase();
  if (status === "refunded") return "CREDIT";
  return "DEBIT";
}

function refNamespace(ref = "") {
  if (/^\d{10,16}$/.test(ref) || /^[•]+\d{2,4}$/.test(ref)) return "upi_rrn";
  const prefixMatch = ref.match(/^([a-z]{2,10})[-_]/i);
  if (prefixMatch) return `prefix:${prefixMatch[1].toLowerCase()}`;
  return "opaque";
}

function isConflictingCrossSourceRef(refA, refB, hashesA, hashesB) {
  if (!refA || !refB) return false;
  if (refA === refB) return false;
  for (const h of hashesA) {
    if (hashesB.has(h)) return false;
  }
  const nsA = refNamespace(refA);
  const nsB = refNamespace(refB);
  return nsA === nsB;
}

function isRecurringPaymentEntry(payment = {}) {
  return Boolean(
    payment.payment_type === "subscription" ||
      payment.category === "SUBSCRIPTION" ||
      payment.is_potential_recurring ||
      payment.recurring_classification === "POTENTIAL_RECURRING"
  );
}
function daysBetweenYmd(a, b) {
  if (!a || !b || !/^\d{4}-\d{2}-\d{2}$/.test(a) || !/^\d{4}-\d{2}-\d{2}$/.test(b)) return null;
  const d1 = new Date(`${a}T00:00:00Z`);
  const d2 = new Date(`${b}T00:00:00Z`);
  if (Number.isNaN(d1.getTime()) || Number.isNaN(d2.getTime())) return null;
  return Math.abs(Math.round((d1.getTime() - d2.getTime()) / 86400000));
}

function mergeTwoPaymentRecords(primary, secondary) {
  const linked = new Set([
    ...(Array.isArray(primary.linked_sources) ? primary.linked_sources : [primary.source]),
    ...(Array.isArray(secondary.linked_sources) ? secondary.linked_sources : [secondary.source]),
  ].filter(Boolean));

  const primaryMeta = primary.metadata && typeof primary.metadata === "object" ? primary.metadata : {};
  const secondaryMeta = secondary.metadata && typeof secondary.metadata === "object" ? secondary.metadata : {};
  const mergedSourcesList = [...linked];

  // Prefer keeping higher-strength / richer metadata while never losing email URL or bank rail/UPI proof
  return {
    ...secondary,
    ...primary,
    next_billing_date: primary.next_billing_date || secondary.next_billing_date || null,
    billing_cycle: primary.billing_cycle || secondary.billing_cycle || null,
    original_email_url: primary.original_email_url || secondary.original_email_url || null,
    email_id: primary.email_id || secondary.email_id || null,
    gmail_account_email: primary.gmail_account_email || secondary.gmail_account_email || null,
    payment_rail: primary.payment_rail || secondary.payment_rail || null,
    upi_reference: primary.upi_reference || secondary.upi_reference || null,
    upi_vpa: primary.upi_vpa || secondary.upi_vpa || null,
    narration_summary: primary.narration_summary || secondary.narration_summary || null,
    recurring_classification: primary.recurring_classification || secondary.recurring_classification || null,
    is_potential_recurring: Boolean(primary.is_potential_recurring || secondary.is_potential_recurring),
    potential_recurring_cycle: primary.potential_recurring_cycle || secondary.potential_recurring_cycle || null,
    potential_recurring_occurrences:
      primary.potential_recurring_occurrences || secondary.potential_recurring_occurrences || null,
    is_bank_transaction: Boolean(primary.is_bank_transaction || secondary.is_bank_transaction),
    linked_sources: mergedSourcesList,
    metadata: {
      ...secondaryMeta,
      ...primaryMeta,
      payment_rail: primaryMeta.payment_rail || secondaryMeta.payment_rail || primary.payment_rail || secondary.payment_rail || null,
      upi_reference: primaryMeta.upi_reference || secondaryMeta.upi_reference || primary.upi_reference || secondary.upi_reference || null,
      upi_vpa: primaryMeta.upi_vpa || secondaryMeta.upi_vpa || primary.upi_vpa || secondary.upi_vpa || null,
      narration_summary: primaryMeta.narration_summary || secondaryMeta.narration_summary || primary.narration_summary || secondary.narration_summary || null,
      bank_name: primaryMeta.bank_name || secondaryMeta.bank_name || null,
      masked_account_number: primaryMeta.masked_account_number || secondaryMeta.masked_account_number || null,
      linked_sources: mergedSourcesList,
      cross_source_merged: mergedSourcesList.length > 1,
    },
  };
}

/**
 * Deduplicates payment records safely without collapsing legitimate transactions:
 * - Same source:
 *   - Identical non-empty external transaction ID (`payment_id`) -> deduplicated
 *   - Different non-empty `payment_id`s -> NEVER merged (even on same day/merchant/amount)
 *   - Different calendar days -> NEVER merged
 * - Cross-source (Bank/BANK_SANDBOX <-> Gmail <-> Manual <-> SMS <-> Receipt):
 *   - Merged 1-to-1 ONLY when user, direction, status, currency, merchant match AND either:
 *     (a) identical genuine external UTR/UPI/gateway reference, OR
 *     (b) compatible amount (<=1%/₹1) & date (<=2 days) without conflicting genuine references.
 *   - Both source provenance references & bank/Gmail metadata are preserved on the merged record.
 */
function mergeDuplicatePayments(payments = []) {
  const results = [];
  const pairedFamilies = []; // per result index: Set<string> of source families already merged into it
  const byTxnId = new Map();
  const byMerchantDay = new Map();

  for (const payment of payments) {
    const userId = payment.user_id !== undefined && payment.user_id !== null ? String(payment.user_id) : "0";
    const source = String(payment.source || "unknown").toLowerCase();
    const family = sourceFamily(source);
    const mailboxScope = source === "gmail"
      ? String(payment.gmail_connection_id || payment.gmail_account_email || "unassigned").toLowerCase()
      : `source:${source}`;
    const userScope = `${userId}|${mailboxScope}`;
    const txnId = payment.payment_id ? String(payment.payment_id).trim() : "";
    const crossRef = getGenuineCrossSourceRef(payment);
    const refHashes = getRefHashes(payment);
    const merchant = payment.normalized_merchant || canonicalServiceName(payment.service_name);
    const canonMerchant = canonicalServiceName(merchant || payment.service_name);
    const amount = Number(payment.amount) || 0;
    const currency = String(payment.currency || "INR").toUpperCase();
    const dayKey = getPaymentDayKey(payment);
    const direction = normalizedDirectionOf(payment);
    const payStatus = String(payment.payment_status || "completed").toLowerCase();
    const isRecurringIncoming = isRecurringPaymentEntry(payment);
    const merchantDayKey = [userScope, merchant, amount, currency, dayKey].join("|");

    // Step A: Cross-source deduplication across Bank / Gmail / Manual / SMS / Receipt
    // Priority order: (1) Exact reference/hash match, (2) Same-day attribute match, (3) Tightened fallback (<=1 day non-recurring, <=2 days recurring)
    let bestCrossIdx = -1;
    let bestCrossScore = -1;

    for (let idx = 0; idx < results.length; idx += 1) {
      const existing = results[idx];
      const existingUser = existing.user_id !== undefined && existing.user_id !== null ? String(existing.user_id) : "0";
      if (existingUser !== userId) continue;

      const existingFamily = sourceFamily(existing.source);
      if (existingFamily === family) continue; // Same source handled strictly by Step B
      if (pairedFamilies[idx]?.has(family)) continue; // 1-to-1 pairing guard

      if (normalizedDirectionOf(existing) !== direction) continue;
      const existingStatus = String(existing.payment_status || "completed").toLowerCase();
      if (existingStatus !== payStatus) continue;

      const existingRef = getGenuineCrossSourceRef(existing);
      const existingHashes = getRefHashes(existing);

      let hasHashOrExactRefMatch = Boolean(crossRef && existingRef && crossRef === existingRef);
      if (!hasHashOrExactRefMatch && refHashes.size > 0 && existingHashes.size > 0) {
        for (const h of refHashes) {
          if (existingHashes.has(h)) {
            hasHashOrExactRefMatch = true;
            break;
          }
        }
      }

      if (hasHashOrExactRefMatch) {
        bestCrossIdx = idx;
        bestCrossScore = 1000;
        break;
      }

      if (crossRef && existingRef && isConflictingCrossSourceRef(crossRef, existingRef, refHashes, existingHashes)) {
        continue;
      }

      const existingCurr = String(existing.currency || "INR").toUpperCase();
      if (existingCurr !== currency) continue;

      const existingMerchant = canonicalServiceName(existing.normalized_merchant || existing.service_name);
      if (!canonMerchant || canonMerchant === "unknown" || canonMerchant !== existingMerchant) continue;

      const existingAmt = Number(existing.amount) || 0;
      const tol = Math.max(1, Math.max(amount, existingAmt) * 0.01);
      if (Math.abs(amount - existingAmt) > tol) continue;

      const gapDays = daysBetweenYmd(dayKey, getPaymentDayKey(existing));
      const bothRecurring = isRecurringIncoming && isRecurringPaymentEntry(existing);
      const maxGapDays = bothRecurring ? 2 : 1;
      if (gapDays === null || gapDays > maxGapDays) continue;

      const score = gapDays === 0 ? 500 : gapDays === 1 ? 200 : 100;
      if (score > bestCrossScore) {
        bestCrossScore = score;
        bestCrossIdx = idx;
      }
    }

    if (bestCrossIdx !== -1) {
      results[bestCrossIdx] = mergeTwoPaymentRecords(results[bestCrossIdx], payment);
      pairedFamilies[bestCrossIdx].add(family);
      continue;
    }

    // Step B: Strict same-source deduplication
    // Case 1: Record has explicit transaction ID
    if (txnId) {
      const txnKey = `${userScope}|${txnId}`;
      const existingIdx = byTxnId.get(txnKey);
      if (existingIdx !== undefined) {
        const existing = results[existingIdx];
        if (!existing.next_billing_date && payment.next_billing_date) {
          results[existingIdx] = mergeTwoPaymentRecords(payment, existing);
        }
        continue;
      }

      // Check if an un-ID'd record exists on same source for exact same merchant/amount/currency/day
      const candidateIndices = byMerchantDay.get(merchantDayKey) || [];
      const unIdMatchIdx = candidateIndices.find((idx) => !results[idx].payment_id);
      if (unIdMatchIdx !== undefined) {
        results[unIdMatchIdx] = mergeTwoPaymentRecords(payment, results[unIdMatchIdx]);
        byTxnId.set(txnKey, unIdMatchIdx);
        continue;
      }

      const newIdx = results.length;
      results.push(payment);
      pairedFamilies.push(new Set([family]));
      byTxnId.set(txnKey, newIdx);
      byMerchantDay.set(merchantDayKey, [...candidateIndices, newIdx]);
      continue;
    }

    // Case 2: Record lacks transaction ID
    const candidateIndices = byMerchantDay.get(merchantDayKey) || [];
    if (candidateIndices.length > 0) {
      const existingIdx = candidateIndices[0];
      const existing = results[existingIdx];
      const existingMerchant = String(existing.service_name || "").trim().toLowerCase();
      const currentMerchant = String(payment.service_name || "").trim().toLowerCase();
      if (
        !existing.payment_id &&
        existingMerchant !== currentMerchant &&
        String(payment.service_name || "").length < String(existing.service_name || "").length
      ) {
        results[existingIdx] = mergeTwoPaymentRecords(payment, existing);
      }
      continue;
    }

    const newIdx = results.length;
    results.push(payment);
    pairedFamilies.push(new Set([family]));
    byMerchantDay.set(merchantDayKey, [newIdx]);
  }

  return results;
}

module.exports = { mergeDuplicatePayments };
