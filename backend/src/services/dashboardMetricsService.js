const { convertAmount, normalizeCurrencyCode } = require("./fxService");
const { resolvePaymentCategory } = require("../utils/categoryResolver");
const { normalizeStatus } = require("./subscriptionPipelineService");
const { getSanitizedApiKey } = require("./aiService");
const { GoogleGenAI } = require("@google/genai");

function round2(n) {
  return Math.round(((Number(n) || 0) + Number.EPSILON) * 100) / 100;
}

function getTodayCalendarStr() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function toCalendarStr(raw) {
  if (!raw) return null;
  if (typeof raw === "string") {
    const isoMatch = raw.trim().match(/^(\d{4}-\d{2}-\d{2})/);
    if (isoMatch) return isoMatch[1];
  }
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

function daysBetweenCalendar(fromStr, toStr) {
  if (!fromStr || !toStr) return null;
  const a = new Date(`${fromStr}T00:00:00Z`);
  const b = new Date(`${toStr}T00:00:00Z`);
  if (Number.isNaN(a.getTime()) || Number.isNaN(b.getTime())) return null;
  return Math.round((b.getTime() - a.getTime()) / 86400000);
}

function resolveConvertedValue(item, baseCurrency, fxRates) {
  const base = normalizeCurrencyCode(baseCurrency) || "INR";
  if (
    item.converted_amount !== undefined &&
    item.converted_amount !== null &&
    String(item.base_currency || "").toUpperCase() === base
  ) {
    return Number(item.converted_amount) || 0;
  }
  const origAmt = Number(item.amount) || 0;
  const origCurr = normalizeCurrencyCode(item.currency) || base;
  if (origCurr === base) return origAmt;
  const conv = convertAmount(origAmt, origCurr, base, fxRates || null);
  return conv.is_converted ? conv.converted_amount : 0;
}

function scaleMonthlyAmount(amount, billingCycle) {
  const val = Number(amount) || 0;
  const cycle = String(billingCycle || "monthly").toLowerCase();
  if (cycle.includes("half") || cycle.includes("semi")) return val / 6;
  if (cycle.includes("year") || cycle.includes("annual")) return val / 12;
  if (cycle.includes("quarter")) return val / 3;
  if (cycle.includes("week")) return val * 4.33;
  return val;
}

function formatMoneySimple(amount, currency = "INR") {
  const code = normalizeCurrencyCode(currency) || "INR";
  try {
    return new Intl.NumberFormat(code === "INR" ? "en-IN" : "en-US", {
      style: "currency",
      currency: code,
      maximumFractionDigits: 2,
    }).format(Number(amount) || 0);
  } catch {
    return `${code} ${(Number(amount) || 0).toFixed(2)}`;
  }
}

function filterPaymentsByPeriod(payments, periodRaw) {
  if (!periodRaw || periodRaw === "all") return payments;
  const p = String(periodRaw).toLowerCase().trim();
  const now = new Date();
  let start = null;

  if (p === "24h") start = new Date(now.getTime() - 24 * 3600 * 1000);
  else if (p === "1w" || p === "7d") start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 6);
  else if (p === "1m" || p === "30d") start = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29);
  else if (p === "6m") start = new Date(now.getFullYear(), now.getMonth() - 5, 1);
  else if (p === "1y" || p === "12m") start = new Date(now.getFullYear(), now.getMonth() - 11, 1);

  if (!start) return payments;
  start.setHours(0, 0, 0, 0);
  const startMs = start.getTime();
  return payments.filter((item) => {
    const dt = new Date(item.payment_date || item.created_at);
    return !Number.isNaN(dt.getTime()) && dt.getTime() >= startMs;
  });
}

function computeTopSpendingCategories(payments, baseCurrency, fxRates) {
  const categoryTotals = new Map();
  let grandTotal = 0;

  for (const p of payments) {
    // Strictly completed debit spending only
    if (String(p.payment_status || "completed").toLowerCase() !== "completed") continue;
    if (String(p.transaction_direction || "DEBIT").toUpperCase() === "CREDIT") continue;

    const amt = resolveConvertedValue(p, baseCurrency, fxRates);
    if (amt <= 0) continue;

    const category = resolvePaymentCategory(p);
    const curr = categoryTotals.get(category) || { category, amount: 0, count: 0 };
    curr.amount += amt;
    curr.count += 1;
    categoryTotals.set(category, curr);
    grandTotal += amt;
  }

  grandTotal = round2(grandTotal);
  const allSorted = [...categoryTotals.values()]
    .map((entry) => ({
      category: entry.category,
      amount: round2(entry.amount),
      count: entry.count,
      percentage: grandTotal > 0 ? Math.round((entry.amount / grandTotal) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.amount - a.amount);

  return {
    total_amount: grandTotal,
    total_categories_count: allSorted.length,
    base_currency: normalizeCurrencyCode(baseCurrency) || "INR",
    categories: allSorted.slice(0, 4),
  };
}

async function refineExplanationWithGemini(insight, baseCurrency) {
  const apiKey = getSanitizedApiKey();
  if (!apiKey || !insight) return insight.explanation;

  try {
    const ai = new GoogleGenAI({ apiKey });
    const prompt = [
      "Rewrite this verified financial insight cleanly in 1-2 short sentences (max 32 words).",
      "Use ONLY the exact facts, numbers, and merchant/category names provided below. Do not invent any new figures.",
      `Currency: ${baseCurrency}`,
      `Insight: ${JSON.stringify(insight)}`,
    ].join("\n");

    const res = await Promise.race([
      ai.models.generateContent({
        model: process.env.GEMINI_MODEL || "gemini-2.5-flash",
        contents: prompt,
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 2800)),
    ]);

    const txt = res?.text?.trim();
    return txt && txt.length >= 12 ? txt : insight.explanation;
  } catch {
    return insight.explanation;
  }
}

async function buildTopCategoriesAndPrimaryInsight({
  convertedPayments = [],
  convertedGroups = [],
  authoritativeSubs = [],
  crossSourceMatches = [],
  baseCurrency = "INR",
  fxRates = null,
  period = null,
}) {
  const base = normalizeCurrencyCode(baseCurrency) || "INR";
  const scopedPayments = filterPaymentsByPeriod(convertedPayments, period);
  const topSpendingCategories = computeTopSpendingCategories(scopedPayments, base, fxRates);

  // Month-over-month verified comparison across completed debits
  const now = new Date();
  const currentMonthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const prevMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime();
  let currentMonthSpend = 0;
  let prevMonthSpend = 0;

  for (const p of convertedPayments) {
    const dt = new Date(p.payment_date || p.created_at);
    if (Number.isNaN(dt.getTime())) continue;
    const t = dt.getTime();
    const val = resolveConvertedValue(p, base, fxRates);
    if (t >= currentMonthStart) currentMonthSpend += val;
    else if (t >= prevMonthStart && t < currentMonthStart) prevMonthSpend += val;
  }

  currentMonthSpend = round2(currentMonthSpend);
  prevMonthSpend = round2(prevMonthSpend);
  const changePct =
    prevMonthSpend > 0
      ? Math.round((((currentMonthSpend - prevMonthSpend) / prevMonthSpend) * 100 + Number.EPSILON) * 10) / 10
      : null;

  // Nearest active renewal requiring attention (<= 7 days)
  const today = getTodayCalendarStr();
  const nearRenewals = (authoritativeSubs || [])
    .filter((s) => normalizeStatus(s.subscription_status || s.status) === "active")
    .map((s) => {
      const nextDate = toCalendarStr(s.next_billing_date || s.next_renewal_date);
      const daysLeft = daysBetweenCalendar(today, nextDate);
      const val = resolveConvertedValue({ amount: s.amount, currency: s.currency }, base, fxRates);
      return { ...s, nextDate, daysLeft, valInBase: round2(val) };
    })
    .filter((s) => s.daysLeft !== null && s.daysLeft >= 0 && s.daysLeft <= 7)
    .sort((a, b) => a.daysLeft - b.daysLeft || b.valInBase - a.valInBase);

  // Verified cancelled/expired savings with real completed billing evidence
  const verifiedCancelled = (authoritativeSubs || []).filter((s) => {
    const st = normalizeStatus(s.subscription_status || s.status);
    if (st !== "cancelled" && st !== "expired") return false;
    return (
      Number(s.amount) > 0 &&
      Boolean(
        s.last_payment_date ||
          s.payment_date ||
          Number(s.completed_payments_count) > 0 ||
          s.cancellation_date ||
          s.status_verified_at
      )
    );
  });
  const verifiedMonthlySaved = round2(
    verifiedCancelled.reduce((sum, s) => {
      const val = resolveConvertedValue({ amount: s.amount, currency: s.currency }, base, fxRates);
      return sum + scaleMonthlyAmount(val, s.billing_cycle);
    }, 0)
  );

  // Price hikes in recurring subscription groups
  const priceIncreases = (convertedGroups || []).filter((g) => Number(g.price_change) > 0);

  // Pick ONLY the single most important verified insight
  let selectedInsight = null;

  if (prevMonthSpend > 0 && changePct !== null && Math.abs(changePct) >= 10) {
    selectedInsight = {
      id: "spending-delta",
      tone: changePct > 0 ? "warning" : "positive",
      title: changePct > 0 ? "Monthly Spending Increased" : "Monthly Spending Decreased",
      explanation: `Your spending ${changePct > 0 ? "increased" : "decreased"} by ${Math.abs(changePct).toFixed(1)}% this month (${formatMoneySimple(currentMonthSpend, base)} vs ${formatMoneySimple(prevMonthSpend, base)} last month).`,
      metric_label: `${changePct > 0 ? "+" : ""}${changePct.toFixed(1)}%`,
      amount: currentMonthSpend,
      percentage: changePct,
    };
  } else if (nearRenewals.length > 0) {
    const next = nearRenewals[0];
    const whenText = next.daysLeft === 0 ? "today" : `in ${next.daysLeft} day${next.daysLeft === 1 ? "" : "s"}`;
    selectedInsight = {
      id: "upcoming-renewal",
      tone: next.daysLeft <= 2 ? "warning" : "info",
      title: "Upcoming Renewal Requiring Attention",
      explanation: `${next.service_name} renews ${whenText} (${next.nextDate}) for ${formatMoneySimple(next.valInBase, base)}.`,
      metric_label: formatMoneySimple(next.valInBase, base),
      amount: next.valInBase,
    };
  } else if (crossSourceMatches.length > 0) {
    selectedInsight = {
      id: "potential-duplicate",
      tone: "warning",
      title: "Potential Duplicate Subscription",
      explanation: `${crossSourceMatches.length} potential cross-source subscription overlap${crossSourceMatches.length === 1 ? "" : "s"} detected across your connected accounts for review.`,
      metric_label: `${crossSourceMatches.length} match${crossSourceMatches.length === 1 ? "" : "es"}`,
    };
  } else if (priceIncreases.length > 0) {
    const hiked = priceIncreases[0];
    const amt = resolveConvertedValue({ amount: hiked.price_change, currency: hiked.currency }, base, fxRates);
    selectedInsight = {
      id: "price-increase",
      tone: "warning",
      title: "Subscription Price Increase Detected",
      explanation: `${hiked.service_name} increased by ${formatMoneySimple(amt, base)} compared with your prior billing cycle.`,
      metric_label: `+${formatMoneySimple(amt, base)}`,
      amount: amt,
    };
  } else if (topSpendingCategories.categories.length > 0) {
    const topCat = topSpendingCategories.categories[0];
    selectedInsight = {
      id: "top-category",
      tone: "info",
      title: "Highest Spending Category",
      explanation: `${topCat.category} leads your completed spending at ${formatMoneySimple(topCat.amount, base)}, representing ${topCat.percentage}% of total tracked spend.`,
      metric_label: `${topCat.percentage}% · ${formatMoneySimple(topCat.amount, base)}`,
      amount: topCat.amount,
      percentage: topCat.percentage,
    };
  } else if (verifiedMonthlySaved > 0) {
    selectedInsight = {
      id: "verified-savings",
      tone: "positive",
      title: "Verified Subscription Savings",
      explanation: `${verifiedCancelled.length} verified cancelled/expired plan${verifiedCancelled.length === 1 ? "" : "s"} represent ${formatMoneySimple(verifiedMonthlySaved, base)}/month in stopped charges.`,
      metric_label: `${formatMoneySimple(verifiedMonthlySaved, base)}/mo`,
      amount: verifiedMonthlySaved,
    };
  } else if (prevMonthSpend > 0 && changePct !== null) {
    selectedInsight = {
      id: "spending-delta",
      tone: changePct > 0 ? "warning" : "positive",
      title: changePct >= 0 ? "Monthly Spending Comparison" : "Monthly Spending Decreased",
      explanation: `Your spending changed by ${changePct >= 0 ? "+" : ""}${changePct.toFixed(1)}% compared to last month (${formatMoneySimple(currentMonthSpend, base)} vs ${formatMoneySimple(prevMonthSpend, base)}).`,
      metric_label: `${changePct >= 0 ? "+" : ""}${changePct.toFixed(1)}%`,
      amount: currentMonthSpend,
      percentage: changePct,
    };
  }

  if (selectedInsight) {
    selectedInsight.explanation = await refineExplanationWithGemini(selectedInsight, base);
  }

  return {
    top_spending_categories: topSpendingCategories,
    primary_ai_insight: selectedInsight
      ? {
          available: true,
          base_currency: base,
          insight: selectedInsight,
          empty_message: null,
        }
      : {
          available: false,
          base_currency: base,
          insight: null,
          empty_message: "Not enough data to generate insights.",
        },
  };
}

module.exports = {
  computeTopSpendingCategories,
  buildTopCategoriesAndPrimaryInsight,
};
