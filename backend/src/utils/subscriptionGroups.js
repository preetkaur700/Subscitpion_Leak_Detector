const { analyzeUnusedSubscriptionEvidence } = require("./subscriptionIntelligence");

const MANAGEMENT_URLS = {
  Netflix: "https://www.netflix.com/youraccount",
  Spotify: "https://www.spotify.com/account/subscription/",
  "Amazon Prime": "https://www.amazon.in/gp/primecentral",
  Adobe: "https://account.adobe.com/plans",
  Canva: "https://www.canva.com/settings/billing/",
  "Canva AI": "https://www.canva.com/settings/billing/",
  ChatGPT: "https://chatgpt.com/#settings/Subscription",
  "ChatGPT Go": "https://chatgpt.com/#settings/Subscription",
  "ChatGPT Plus": "https://chatgpt.com/#settings/Subscription",
  "ChatGPT Pro": "https://chatgpt.com/#settings/Subscription",
  "ChatGPT Team": "https://chatgpt.com/#settings/Subscription",
  OpenAI: "https://platform.openai.com/settings/organization/billing",
  "OpenAI API": "https://platform.openai.com/settings/organization/billing",
  Anthropic: "https://claude.ai/settings/billing",
  "Claude Pro": "https://claude.ai/settings/billing",
  "Claude Max": "https://claude.ai/settings/billing",
  "Claude Team": "https://claude.ai/settings/billing",
  "Gemini Advanced": "https://one.google.com/settings",
  "Google AI Pro": "https://one.google.com/settings",
  "Google AI Premium": "https://one.google.com/settings",
  Microsoft: "https://account.microsoft.com/services",
  "Microsoft Copilot": "https://account.microsoft.com/services",
  "Microsoft Copilot Pro": "https://account.microsoft.com/services",
  "GitHub Copilot": "https://github.com/settings/copilot",
  Perplexity: "https://www.perplexity.ai/settings/subscription",
  "Perplexity Pro": "https://www.perplexity.ai/settings/subscription",
  Cursor: "https://www.cursor.com/settings",
  "Cursor AI": "https://www.cursor.com/settings",
  Midjourney: "https://www.midjourney.com/account",
  ElevenLabs: "https://elevenlabs.io/app/subscription",
  Grammarly: "https://account.grammarly.com/subscription",
  Runway: "https://app.runwayml.com/settings/billing",
  "Hugging Face": "https://huggingface.co/settings/billing",
  DeepSeek: "https://platform.deepseek.com/top_up",
  "Google One": "https://one.google.com/settings",
  Notion: "https://www.notion.so/my-integrations",
  "Notion AI": "https://www.notion.so/my-integrations",
};



function canonicalServiceName(name = "") {
  return String(name)
    .replace(/\b(private\s+limited|pvt\.?\s*ltd\.?|limited|ltd\.?)\b/gi, "")
    .replace(/[^a-z0-9]+/gi, " ")
    .trim()
    .toLowerCase();
}

function toDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function normalizeCycle(cycle) {
  if (!cycle) return "";
  const c = String(cycle).toLowerCase().trim();
  if (c.includes("half") || c.includes("semi") || c.includes("biannual")) return "half-yearly";
  if (c.includes("month")) return "monthly";
  if (c.includes("year") || c.includes("annual")) return "yearly";
  if (c.includes("week")) return "weekly";
  if (c.includes("quarter")) return "quarterly";
  return c;
}

function groupSubscriptions(payments = []) {
  const buckets = new Map();
  payments
    .filter((payment) => payment.payment_type === "subscription")
    .forEach((payment) => {
      const key =
        [
          payment.normalized_merchant || canonicalServiceName(payment.service_name) || `payment-${payment.id}`,
          payment.source === "gmail"
            ? `gmail:${payment.gmail_connection_id || String(payment.gmail_account_email || "unassigned").toLowerCase()}`
            : `source:${payment.source || "unknown"}`,
        ].join("|");
      buckets.set(key, [...(buckets.get(key) || []), payment]);
    });

  return [...buckets.values()]
    .map((history) => {
      const ordered = [...history].sort(
        (a, b) =>
          (toDate(a.payment_date || a.created_at) || 0) -
          (toDate(b.payment_date || b.created_at) || 0)
      );

      const latest = ordered.at(-1);
      const amount = Number(latest.amount) || 0;
      const latestCurrency = String(latest.currency || "").toUpperCase().trim();
      const latestCycle = normalizeCycle(latest.billing_cycle);
      const currentDate = latest.payment_date || latest.created_at || null;

      // Find the most recent predecessor with MATCHING currency AND MATCHING billing cycle
      let previous = null;
      for (let i = ordered.length - 2; i >= 0; i--) {
        const candidate = ordered[i];
        const candidateCurrency = String(candidate.currency || "").toUpperCase().trim();
        const candidateCycle = normalizeCycle(candidate.billing_cycle);

        // Disqualify cross-currency comparisons (exchange rates are not price hikes)
        // Disqualify cross-cycle plan changes (e.g., switching monthly to yearly)
        const currencyMatches = latestCurrency === candidateCurrency;
        const cycleMatches = (!latestCycle && !candidateCycle) || (latestCycle === candidateCycle);

        if (currencyMatches && cycleMatches) {
          previous = candidate;
          break;
        }
      }

      const previousAmount = previous ? Number(previous.amount) || 0 : null;
      const previousCurrency = previous ? String(previous.currency || "").toUpperCase().trim() : null;
      const previousDate = previous ? previous.payment_date || previous.created_at || null : null;

      let priceChange = 0;
      let priceChangePct = 0;
      let hasPriceIncrease = false;

      if (previousAmount !== null && previousAmount > 0) {
        priceChange = Math.round((amount - previousAmount) * 100) / 100;
        priceChangePct = Math.round(((amount - previousAmount) / previousAmount) * 10000) / 100;
        hasPriceIncrease = priceChange > 0;
      }

      const cycle = String(latest.billing_cycle || "unknown").toLowerCase();
      const yearlyMultiplier = cycle.includes("week")
        ? 52
        : cycle.includes("quarter")
        ? 4
        : cycle.includes("half") || cycle.includes("semi") || cycle.includes("biannual")
        ? 2
        : cycle.includes("year") || cycle.includes("annual")
        ? 1
        : 12;

      const firstDetected = ordered[0].payment_date || ordered[0].created_at;
      const recurringMonths = Math.max(
        1,
        Math.round(((Date.now() - (toDate(firstDetected) || new Date())) / 86400000) / 30)
      );
      const distinctSources = [...new Set(ordered.map((payment) => payment.source || "unknown"))];

      // Build verified price history chronologically
      const priceHistory = ordered.map((payment, idx) => {
        const pAmount = Number(payment.amount) || 0;
        const pDate = payment.payment_date || payment.created_at || null;
        const pCur = String(payment.currency || "").toUpperCase().trim();
        const pCyc = normalizeCycle(payment.billing_cycle);

        let delta = 0;
        let deltaPct = 0;
        if (idx > 0) {
          // Find preceding matching payment
          for (let j = idx - 1; j >= 0; j--) {
            const prior = ordered[j];
            const priorCur = String(prior.currency || "").toUpperCase().trim();
            const priorCyc = normalizeCycle(prior.billing_cycle);
            if (pCur === priorCur && ((!pCyc && !priorCyc) || pCyc === priorCyc)) {
              const priorAmt = Number(prior.amount) || 0;
              if (priorAmt > 0) {
                delta = Math.round((pAmount - priorAmt) * 100) / 100;
                deltaPct = Math.round(((pAmount - priorAmt) / priorAmt) * 10000) / 100;
              }
              break;
            }
          }
        }

        return {
          id: payment.id,
          date: pDate,
          amount: pAmount,
          currency: pCur,
          billing_cycle: payment.billing_cycle,
          source: payment.source || "unknown",
          price_change: delta,
          price_change_pct: deltaPct,
        };
      });

      const baseGroup = {
        ...latest,
        amount,
        currency: latestCurrency,
        current_amount: amount,
        current_currency: latestCurrency,
        current_date: currentDate,
        previous_amount: previousAmount,
        previous_currency: previousCurrency,
        previous_date: previousDate,
        price_change: priceChange,
        price_change_pct: priceChangePct,
        has_price_increase: hasPriceIncrease,
        normalized_merchant:
          latest.normalized_merchant || canonicalServiceName(latest.service_name),
        primary_source: latest.source || "unknown",
        sources: distinctSources,
        history: ordered.map((payment) => ({ ...payment, amount: Number(payment.amount) || 0 })),
        price_history: priceHistory,
        first_detected: firstDetected,
        confidence: Math.max(...ordered.map((payment) => Number(payment.confidence) || 0)),
        yearly_increase_impact: hasPriceIncrease ? priceChange * yearlyMultiplier : 0,
        recurring_months: recurringMonths,
        management_url: MANAGEMENT_URLS[latest.service_name] || null,
      };

      const unusedEvidence = analyzeUnusedSubscriptionEvidence(baseGroup);

      return {
        ...baseGroup,
        unused_evidence: unusedEvidence,
        needs_review: unusedEvidence.is_candidate,
        evidence_status: unusedEvidence.status_label,
        evidence_confidence: unusedEvidence.confidence_percentage,
        estimated_annual_cost: unusedEvidence.estimated_annual_cost,
      };
    })
    .sort(
      (a, b) =>
        (toDate(a.next_billing_date) || new Date("2999-01-01")) -
        (toDate(b.next_billing_date) || new Date("2999-01-01"))
    );
}

module.exports = { canonicalServiceName, groupSubscriptions };
