const { GoogleGenAI } = require("@google/genai");

/**
 * Intelligent local fallback analyzer used when no external LLM key is configured
 * or when external service quota is exceeded.
 */
function analyzeLocally(question, data, userName) {
  const q = (question || "").toLowerCase();
  const currency = data.currency || "INR";
  const symbol = currency === "INR" ? "₹" : "$";
  const subs = data.subscriptions || [];
  const monthly = data.monthlyComparison || {};

  if (!subs.length && (!data.recentPayments || !data.recentPayments.length)) {
    return `Hello ${userName}! No payment or subscription records have been detected in your account yet. Connect your Gmail in Settings to scan receipts and subscriptions so I can analyze your finances.`;
  }

  // 1. Price increases / subscription cost hikes (check before general spending)
  if (q.includes("price") || q.includes("rate") || q.includes("hike") || (q.includes("subscription") && q.includes("increase"))) {
    const increased = subs.filter((s) => s.price_change > 0);
    if (!increased.length) {
      return `No price increases were detected across your subscriptions. All current rates match your previous billing history.`;
    }
    const hikeList = increased.map((s) => `• **${s.service_name}**: increased by +${symbol}${s.price_change.toFixed(2)} (from ${symbol}${s.previous_amount} to ${symbol}${s.amount}). Estimated yearly impact: +${symbol}${(s.yearly_increase_impact || s.price_change * 12).toFixed(2)}.`).join("\n");
    return `We detected price increases on ${increased.length} subscription(s):\n\n${hikeList}`;
  }

  // 2. Spending increase / month-to-month change
  if (q.includes("spending") || q.includes("spend") || q.includes("increase") || q.includes("spike") || q.includes("more")) {
    if (monthly.changePct === null || monthly.changePct === undefined) {
      return `We need at least two months of payment history to compute month-to-month changes. Your current month spending is ${symbol}${monthly.currentMonthSpend?.toFixed(2) || 0}.`;
    }
    if (monthly.changeAmount <= 0) {
      return `Good news! Your spending did not increase this month. In fact, you spent ${symbol}${Math.abs(monthly.changeAmount).toFixed(2)} less (${Math.abs(monthly.changePct).toFixed(1)}% drop) than last month.`;
    }
    const driver = monthly.topContributor ? `The primary driver was ${monthly.topContributor.service_name} (${symbol}${Number(monthly.topContributor.amount).toFixed(2)}).` : "";
    return `Your spending increased by ${monthly.changePct.toFixed(1)}% (+${symbol}${monthly.changeAmount.toFixed(2)}) this month compared to last month (${symbol}${monthly.currentMonthSpend?.toFixed(2)} vs ${symbol}${monthly.previousMonthSpend?.toFixed(2)}). ${driver} Review your Analytics tab for complete transaction details.`;
  }

  // 3. Leak Score inquiries (check before general leak keyword)
  if (q.includes("leak score") || q.includes("score")) {
    const ls = data.leakScore || {};
    const scoreVal = ls.score !== undefined ? ls.score : 0;
    const risk = ls.risk_level || "Low Risk";
    const annualSavings = ls.potential_annual_savings ? `${symbol}${ls.potential_annual_savings.toFixed(2)}` : "None";
    const count = ls.candidates_count || 0;
    return `Your SubSense Portfolio Leak Score is **${scoreVal}/100** (${risk}). We identified **${count}** subscription(s) marked Potentially Unused or Needing Review, representing **${annualSavings}/year** in potential savings.`;
  }

  // 4. Unnecessary or unused subscriptions / leaks
  if (q.includes("unnecessary") || q.includes("unused") || q.includes("leak") || q.includes("cancel") || q.includes("review")) {
    const candidates = subs.filter((s) => s.unused_evidence?.is_candidate || s.needs_review);
    if (!candidates.length) {
      return `None of your subscriptions are flagged as potentially unused or needing review. All ${subs.length} detected subscriptions appear actively managed with normal billing cadence.`;
    }
    const candidateList = candidates.slice(0, 3).map((s) => {
      const ev = s.unused_evidence || {};
      const statusLabel = ev.status_label || "Needs review";
      const conf = ev.confidence_percentage ? `${ev.confidence_percentage}% confidence` : "Needs review";
      const annualCost = ev.estimated_annual_cost ? `${symbol}${ev.estimated_annual_cost.toFixed(2)}/year` : `${symbol}${(Number(s.amount) * 12).toFixed(2)}/year`;
      const lastPay = ev.last_detected_payment?.formatted_date ? `Last payment: ${ev.last_detected_payment.formatted_date}` : "Recent payment detected";
      const recCount = ev.number_of_recurring_payments ? `${ev.number_of_recurring_payments} recurring payments` : `${s.recurring_months || 1} months tenure`;
      const reason = ev.reason ? `\n   *Reason*: ${ev.reason}` : "";
      return `• **${s.service_name}** [${statusLabel} · ${conf}]\n   *Cost*: ${symbol}${s.amount}/${s.billing_cycle || "month"} (~${annualCost}) · ${lastPay} · ${recCount}${reason}`;
    }).join("\n\n");

    return `Based on payment cadence, renewal history, and billing records, here is the Unused Subscription Evidence:\n\n${candidateList}\n\n*Note: SubSense AI evaluates billing activity and auto-renewal records without tracking personal app logins. Review these before their next renewal.*`;
  }

  // 5. How much can I save
  if (q.includes("save") || q.includes("saving") || q.includes("cut")) {
    const ls = data.leakScore || {};
    const candidates = subs.filter((s) => s.unused_evidence?.is_candidate || s.needs_review || s.price_change > 0);
    const targetSubs = candidates.length ? candidates : subs.slice(0, 2);
    const monthlySaving = targetSubs.reduce((acc, s) => acc + (Number(s.amount) || 0), 0);
    const yearlySaving = ls.potential_annual_savings || (monthlySaving * 12);
    return `By optimizing or cancelling subscriptions identified as Potentially Unused or Needing Review (${targetSubs.map((s) => s.service_name).join(", ")}), you could save up to **${symbol}${monthlySaving.toFixed(2)}/month** (**${symbol}${yearlySaving.toFixed(2)}/year**).`;
  }

  // General default answer
  const activeSubs = subs.filter((s) => s.subscription_status === "active" || !s.subscription_status);
  const totalMonthly = activeSubs.reduce((sum, s) => sum + (Number(s.amount) || 0), 0);
  return `You currently have ${activeSubs.length} active subscriptions totaling ${symbol}${totalMonthly.toFixed(2)}/month (${symbol}${(totalMonthly * 12).toFixed(2)}/year). Your top services are ${subs.slice(0, 3).map((s) => s.service_name).join(", ") || "none detected"}.`;
}

/**
 * Retrieve and sanitize the Gemini API key from environment variables.
 * Returns null if the key is missing, empty, or an unreplaced placeholder.
 */
function getSanitizedApiKey() {
  const raw = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "";
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) return null;

  const placeholders = [
    "your_gemini_api_key_here",
    "your_gemini_api_key",
    "your_api_key_here",
    "your_api_key",
    "your_key_here",
    "your_google_api_key_here",
    "enter_your_api_key_here",
    "placeholder",
    "undefined",
    "null",
  ];

  if (placeholders.includes(trimmed.toLowerCase())) {
    return null;
  }

  return trimmed;
}

/**
 * Redact potential API keys or sensitive credential patterns from error messages.
 */
function sanitizeError(err) {
  const raw = err?.message || String(err || "Unknown error");
  return raw
    .replace(/(?:AIza|AQ\.)[0-9A-Za-z_\-]{20,}/g, "[REDACTED_API_KEY]")
    .replace(/(?:key|token|apiKey)[=:\s]+([a-zA-Z0-9_\-\.]{10,})/gi, "key=[REDACTED]")
    .replace(/https?:\/\/[^\s]+/g, (url) => url.replace(/([?&](?:key|token|apiKey)=)[^&\s]+/gi, "$1[REDACTED]"));
}

/**
 * Ask SubSense AI financial advisor using Google GenAI SDK with graceful fallback
 */
async function askFinancialAdvisor({ question, financialData, userName = "User" }) {
  const apiKey = getSanitizedApiKey();

  // Build clean, privacy-preserving structured context
  const structuredContext = {
    userName,
    currency: financialData.currency || "INR",
    totalSpending: financialData.totalSpending,
    totalPaymentsCount: financialData.totalPaymentsCount,
    leakScore: financialData.leakScore || null,
    monthlyComparison: {
      currentMonthSpend: financialData.currentMonthSpend,
      previousMonthSpend: financialData.previousMonthSpend,
      changeAmount: financialData.changeAmount,
      changePct: financialData.changePct,
      topContributor: financialData.topContributor,
    },
    subscriptions: (financialData.subscriptions || []).map((s) => ({
      service_name: s.service_name,
      amount: Number(s.amount) || 0,
      currency: s.currency || financialData.currency,
      billing_cycle: s.billing_cycle || "monthly",
      category: s.category || "Other",
      status: s.subscription_status || "active",
      next_billing_date: s.next_billing_date || null,
      first_detected: s.first_detected || null,
      recurring_months: s.recurring_months || 1,
      price_change: s.price_change || 0,
      previous_amount: s.previous_amount || null,
      yearly_increase_impact: s.yearly_increase_impact || 0,
      needs_review: Boolean(s.needs_review),
      unused_evidence: s.unused_evidence ? {
        is_candidate: s.unused_evidence.is_candidate,
        status_label: s.unused_evidence.status_label,
        confidence_percentage: s.unused_evidence.confidence_percentage,
        estimated_annual_cost: s.unused_evidence.estimated_annual_cost,
        last_detected_payment: s.unused_evidence.last_detected_payment,
        number_of_recurring_payments: s.unused_evidence.number_of_recurring_payments,
        evidence_found: s.unused_evidence.evidence_found,
        reason: s.unused_evidence.reason,
      } : null,
    })),
    recentPaymentsSample: (financialData.recentPayments || []).slice(0, 10).map((p) => ({
      service_name: p.service_name,
      amount: Number(p.amount) || 0,
      type: p.payment_type,
      date: p.payment_date || p.created_at,
    })),
  };

  // If API key is not configured, immediately use the intelligent local fallback
  if (!apiKey) {
    console.warn("[aiService] GEMINI_API_KEY is empty or not configured. Using intelligent local fallback.");
    const fallbackAnswer = analyzeLocally(question, structuredContext, userName);
    return {
      answer: fallbackAnswer,
      provider: "local_heuristic_fallback",
      note: "Configure GEMINI_API_KEY in backend/.env for generative AI responses.",
    };
  }

  // Safely initialize the Google GenAI client
  let ai = null;
  try {
    ai = new GoogleGenAI({ apiKey });
  } catch (initErr) {
    const sanitizedInitErr = sanitizeError(initErr);
    console.warn(`[aiService] Failed to initialize GoogleGenAI client (${sanitizedInitErr}). Falling back to local analyzer.`);
    const fallbackAnswer = analyzeLocally(question, structuredContext, userName);
    return {
      answer: fallbackAnswer,
      provider: "local_heuristic_fallback",
      note: `AI initialization failed (${sanitizedInitErr}). Showing structured data analysis.`,
    };
  }

  const systemInstruction = `You are SubSense AI, a professional, concise, and highly accurate personal financial intelligence assistant.
You specialize in subscription tracking, recurring payment leak detection, and cost optimization.

You are provided with verified, structured financial records belonging to the authenticated user.
Rules you must strictly follow:
1. Ground every answer strictly in the provided JSON data. Never hallucinate services, amounts, or dates that are not in the data.
2. Do not invent usage data that does not exist in Gmail/payment records (e.g. do NOT fabricate app login times or claim user hasn't opened an app).
3. When asked about unnecessary, unused, or leak subscriptions, review 'unused_evidence':
   - Use wording such as "Potentially unused" or "Needs review" when evidence is insufficient.
   - Never claim a subscription is definitely unused unless there is direct evidence (such as recurring charges continuing on a cancelled/paused status).
   - Quote the concrete 'evidence_found', 'confidence_percentage', 'estimated_annual_cost', 'last_detected_payment', and 'reason'.
4. When asked about the Leak Score, cite the 'leakScore' object (score out of 100, risk level, and potential annual savings).
5. If the user asks "Why did my spending increase?", compare currentMonthSpend with previousMonthSpend and cite specific services that contributed to the increase.
6. If the user asks "How much can I save?", estimate monthly and annual savings by reviewing candidates with potential leaks or price hikes.
7. If the user asks "Which subscription increased in price?", check subscriptions with price_change > 0 and report previous vs current amounts.
8. If data is insufficient or empty, politely explain what data is missing and advise them to sync Gmail.
9. Format numbers with currency symbols (e.g., ₹ for INR or $ for USD) and bold key figures or service names. Be concise, direct, and actionable (2 to 4 sentences or a concise bulleted list).`;

  const userPrompt = `USER FINANCIAL DATA:
${JSON.stringify(structuredContext, null, 2)}

USER QUESTION:
"${question}"

Provide a concise, direct, and helpful answer.`;

  // Candidate models to attempt: prioritize configured model, fallback to supported Flash models
  const configuredModel = typeof process.env.GEMINI_MODEL === "string" ? process.env.GEMINI_MODEL.trim() : "";
  const candidateModels = Array.from(new Set([
    ...(configuredModel ? [configuredModel] : []),
    "gemini-3.5-flash-lite",
    "gemini-3.8-flash",
    "gemini-flash-latest",
    "gemini-2.5-flash",
  ]));

  let lastError = null;

  for (const modelName of candidateModels) {
    try {
      const response = await ai.models.generateContent({
        model: modelName,
        contents: userPrompt,
        config: {
          systemInstruction,
          temperature: 0.2,
        },
      });

      const text = response?.text;
      if (typeof text === "string" && text.trim().length > 0) {
        return {
          answer: text.trim(),
          provider: `google_${modelName}`,
          note: null,
        };
      }
    } catch (err) {
      lastError = err;
      const sanitizedMsg = sanitizeError(err);
      console.warn(`[aiService] Gemini call with model '${modelName}' failed: ${sanitizedMsg}`);

      const lowerMsg = (err.message || "").toLowerCase();
      // If error indicates an authentication/key failure or project issue, avoid futile retries across remaining models
      if (
        lowerMsg.includes("api_key_invalid") ||
        lowerMsg.includes("api key not valid") ||
        lowerMsg.includes("invalid api key") ||
        lowerMsg.includes("unregistered") ||
        lowerMsg.includes("permission_denied") ||
        lowerMsg.includes("permissiondenied") ||
        lowerMsg.includes("403") ||
        lowerMsg.includes("401")
      ) {
        console.warn("[aiService] Gemini credentials invalid or unauthorized. Halting further model attempts.");
        break;
      }
    }
  }

  const sanitizedLastErr = sanitizeError(lastError);
  console.warn(`[aiService] External AI models unavailable (${sanitizedLastErr || "empty response"}). Falling back to local intelligence analyzer.`);
  const fallbackAnswer = analyzeLocally(question, structuredContext, userName);
  return {
    answer: fallbackAnswer,
    provider: "local_heuristic_fallback",
    note: `AI service temporarily unavailable (${sanitizedLastErr || "request failed"}). Showing structured data analysis.`,
  };
}

module.exports = {
  askFinancialAdvisor,
  analyzeLocally,
  getSanitizedApiKey,
  sanitizeError,
};

