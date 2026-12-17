const express = require("express");
const { pool: db } = require("../config/db");
const authMiddleware = require("../middleware/middleware");
const { mergeDuplicatePayments } = require("../utils/paymentDeduplication");
const { groupSubscriptions } = require("../utils/subscriptionGroups");
const { computeLeakScore } = require("../utils/subscriptionIntelligence");
const { askFinancialAdvisor } = require("../services/aiService");
const { getAccountPaymentFilter } = require("../utils/accountFilter");
const { getExchangeRates, convertAmount, normalizeCurrencyCode } = require("../services/fxService");
const { getUserSubscriptions } = require("../services/subscriptionService");
const { normalizeStatus } = require("../services/subscriptionPipelineService");
const { normalizeMerchantName } = require("../utils/merchantNormalizer");
const paymentRoutes = require("./paymentRoutes");
const rateLimit = require("express-rate-limit");

const router = express.Router();

const aiAskLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: Number(process.env.AI_RATE_LIMIT || 20),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many AI analysis requests. Please wait a moment." }
});

/**
 * Helper to extract UTC date safely
 */
function toDate(val) {
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * POST /api/ai/ask
 * Accepts natural-language question from authenticated user,
 * aggregates only the user's payment & subscription records,
 * and generates a concise, accurate answer.
 */
router.post("/ask", authMiddleware, aiAskLimiter, async (req, res) => {
  try {
    const question = typeof req.body?.question === "string" ? req.body.question.trim() : "";
    if (!question) {
      return res.status(400).json({ error: "Please provide a question for SubSense AI." });
    }

    const userId = req.user.id;

    const requestedAccount = req.query?.account || req.body?.account || null;
    const accountFilter = await getAccountPaymentFilter(userId, requestedAccount);
    if (accountFilter.invalidAccount) {
      return res.status(404).json({ error: "Selected Gmail account is not connected to this user." });
    }

    const user = accountFilter.userRecord || { name: "User", email: req.user.email };
    const userName = user.name || user.email?.split("@")[0] || "User";
    const isGmailConnected = accountFilter.isGmailConnected;
    const hasSynced = accountFilter.hasSynced;

    // 2. Fetch authenticated user's active, completed debits across payments + bank transactions
    const [rawDbPayments] = await db.query(
      `SELECT id, payment_type, service_name, normalized_merchant, amount, currency, billing_cycle,
              next_billing_date, payment_date, payment_id, category, confidence,
              subscription_status, created_at, source, gmail_account_email, gmail_connection_id
       FROM payments
       WHERE ${accountFilter.whereClause}
         AND payment_status = 'completed'
         AND COALESCE(transaction_direction, 'DEBIT') <> 'CREDIT'
         AND category IN ('SUBSCRIPTION', 'PAYMENT')
       ORDER BY created_at DESC`,
      accountFilter.params
    );

    const bankPaymentRows = await paymentRoutes.fetchBankTransactionPayments(userId).catch(() => []);
    const rawPayments = [...rawDbPayments, ...bankPaymentRows];
    const authoritativeSubs = await getUserSubscriptions(userId, { account: requestedAccount }).catch(() => []);

    if (rawPayments.length === 0 && authoritativeSubs.length === 0) {
      if (!isGmailConnected && !hasSynced) {
        return res.json({
          success: true,
          question,
          answer: `Hi ${userName}, you don't have any subscription or payment data recorded yet. Please connect your Gmail account or bank source, or add your subscriptions to begin analyzing your spending.`,
          provider: "SubSense Guard",
          note: null,
          dataSummary: {
            totalPayments: 0,
            activeSubscriptions: 0,
            totalSpending: 0,
            currency: "INR",
          },
        });
      }

      if (isGmailConnected && !hasSynced) {
        return res.json({
          success: true,
          question,
          answer: `Hi ${userName}, your Gmail account is connected, but an initial scan has not been completed yet. Please click 'Sync Gmail Now' on your Dashboard to detect your subscriptions and generate AI spending intelligence.`,
          provider: "SubSense Guard",
          note: null,
          dataSummary: {
            totalPayments: 0,
            activeSubscriptions: 0,
            totalSpending: 0,
            currency: "INR",
          },
        });
      }
    }

    // 3. Normalize, deduplicate payments & align subscription status with authoritative `subscriptions` table
    const payments = mergeDuplicatePayments(rawPayments);
    const rawSubscriptions = groupSubscriptions(payments);
    const subscriptions = rawSubscriptions.map((g) => {
      const normM = g.normalized_merchant || normalizeMerchantName(g.service_name);
      const match =
        authoritativeSubs.find(
          (s) => (s.normalized_merchant || normalizeMerchantName(s.service_name)) === normM && s.source === (g.primary_source || g.source)
        ) ||
        authoritativeSubs.find((s) => (s.normalized_merchant || normalizeMerchantName(s.service_name)) === normM);
      if (!match) {
        return {
          ...g,
          subscription_status: normalizeStatus(g.subscription_status),
        };
      }
      return {
        ...g,
        subscription_status: normalizeStatus(match.subscription_status),
        billing_cycle: match.billing_cycle || g.billing_cycle || "unknown",
        next_billing_date: match.next_billing_date ?? g.next_billing_date ?? null,
      };
    });

    // 4. Calculate total and monthly spending trends strictly in user's base currency
    const baseCurrency = normalizeCurrencyCode(req.query?.base_currency || user?.base_currency || "INR") || "INR";
    const fxResult = await getExchangeRates(baseCurrency, userId);
    const rates = fxResult?.rates;

    const now = new Date();
    const currentMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const previousMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);

    let totalSpending = 0;
    let currentMonthSpend = 0;
    let previousMonthSpend = 0;
    const currentMonthPayments = [];

    // Convert payments to base currency before summing to prevent adding mixed currencies raw
    const convertedPayments = payments.map((p) => {
      const origAmount = Number(p.amount) || 0;
      const origCurrency = normalizeCurrencyCode(p.currency) || "INR";
      const conv = convertAmount(origAmount, origCurrency, baseCurrency, rates);
      const effectiveAmount = conv.is_converted
        ? conv.converted_amount
        : (origCurrency === baseCurrency ? origAmount : 0);

      return {
        ...p,
        original_amount: origAmount,
        original_currency: origCurrency,
        converted_amount: conv.is_converted ? conv.converted_amount : null,
        effective_amount: effectiveAmount,
        is_converted: conv.is_converted,
      };
    });

    for (const p of convertedPayments) {
      const amt = p.effective_amount;
      totalSpending += amt;

      const pDate = toDate(p.payment_date || p.created_at);
      if (pDate) {
        if (pDate >= currentMonthStart) {
          currentMonthSpend += amt;
          currentMonthPayments.push(p);
        } else if (pDate >= previousMonthStart && pDate < currentMonthStart) {
          previousMonthSpend += amt;
        }
      }
    }

    totalSpending = Math.round((totalSpending + Number.EPSILON) * 100) / 100;
    currentMonthSpend = Math.round((currentMonthSpend + Number.EPSILON) * 100) / 100;
    previousMonthSpend = Math.round((previousMonthSpend + Number.EPSILON) * 100) / 100;

    const changeAmount = Math.round((currentMonthSpend - previousMonthSpend + Number.EPSILON) * 100) / 100;
    const changePct = previousMonthSpend > 0 ? Math.round(((changeAmount / previousMonthSpend) * 100 + Number.EPSILON) * 10) / 10 : null;

    let topContributor = null;
    if (currentMonthPayments.length) {
      topContributor = [...currentMonthPayments].sort((a, b) => b.effective_amount - a.effective_amount)[0];
    }

    // Convert subscriptions before computing leakScore
    const convertedSubscriptions = subscriptions.map((sub) => {
      const origAmount = Number(sub.amount) || 0;
      const origCurrency = normalizeCurrencyCode(sub.currency) || "INR";
      const conv = convertAmount(origAmount, origCurrency, baseCurrency, rates);
      return {
        ...sub,
        original_amount: origAmount,
        original_currency: origCurrency,
        converted_amount: conv.is_converted ? conv.converted_amount : null,
        effective_amount: conv.is_converted ? conv.converted_amount : (origCurrency === baseCurrency ? origAmount : 0),
        is_converted: conv.is_converted,
      };
    });

    const leakScore = computeLeakScore(convertedSubscriptions, baseCurrency);

    const financialData = {
      currency: baseCurrency,
      totalSpending,
      totalPaymentsCount: payments.length,
      currentMonthSpend,
      previousMonthSpend,
      changeAmount,
      changePct,
      topContributor,
      leakScore,
      subscriptions: convertedSubscriptions,
      recentPayments: convertedPayments.slice(0, 15),
    };

    // 5. Send structured context to AI service
    const aiResult = await askFinancialAdvisor({
      question,
      financialData,
      userName,
    });

    return res.json({
      success: true,
      question,
      answer: aiResult.answer,
      provider: aiResult.provider,
      note: aiResult.note || null,
      dataSummary: {
        totalPayments: payments.length,
        activeSubscriptions: subscriptions.filter((s) => normalizeStatus(s.subscription_status) === "active").length,
        totalSpending,
        currency: baseCurrency,
      },
    });
  } catch (error) {
    console.error("[aiRoutes] Error processing question:", error);
    return res.status(500).json({ error: "Failed to process question with SubSense AI. Please try again." });
  }
});

module.exports = router;
