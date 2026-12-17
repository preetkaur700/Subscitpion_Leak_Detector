const express = require("express");
const { pool: db } = require("../config/db");
const authMiddleware = require("../middleware/middleware");
const { mergeDuplicatePayments } = require("../utils/paymentDeduplication");
const { groupSubscriptions } = require("../utils/subscriptionGroups");
const { computeLeakScore } = require("../utils/subscriptionIntelligence");
const { getAccountPaymentFilter } = require("../utils/accountFilter");
const {
  getExchangeRates,
  convertDashboardPortfolio,
  convertAmount,
  normalizeCurrencyCode,
  getUserCustomCurrencies,
} = require("../services/fxService");
const crypto = require("crypto");
const { normalizeMerchantName } = require("../utils/merchantNormalizer");
const { parseObject, withUserCorrections } = require("../utils/editAudit");
const { ingestSubscription, getUserSubscriptions, getCrossSourceMatches } = require("../services/subscriptionService");
const { normalizeStatus } = require("../services/subscriptionPipelineService");
const { buildTopCategoriesAndPrimaryInsight } = require("../services/dashboardMetricsService");
const { resolveSpendingCategory, resolveTransactionType } = require("../services/categoryService");
const { detectBankRecurringSummary } = require("../modules/bankIntegration/bank.sync.service");
const { isSandboxEnabled } = require("../modules/bankIntegration/bank.provider");

const {
  isValidGmailMessageId,
  buildGmailMessageUrl,
  buildGmailUrl,
} = require("../utils/gmailUrlHelper");


const router = express.Router();

/**
 * Reads authorized bank transactions (and BANK_SANDBOX records strictly in non-production
 * sandbox mode) directly from `bank_transactions` without modifying Gmail or manual tables.
 */
async function fetchBankTransactionPayments(userId, options = {}) {
  const includeCredits = Boolean(options.includeCredits);
  const includeNonCompleted = Boolean(options.includeNonCompleted);
  const allowSandbox = process.env.NODE_ENV !== "production" && isSandboxEnabled();
  const envFilter = allowSandbox
    ? "(bt.environment = 'live' OR (bt.environment = 'statement' AND bt.source = 'BANK_STATEMENT') OR (bt.environment = 'sandbox' AND bt.source = 'BANK_SANDBOX'))"
    : "(bt.environment = 'live' OR (bt.environment = 'statement' AND bt.source = 'BANK_STATEMENT'))";
  const directionFilter = includeCredits
    ? ""
    : "AND bt.direction = 'Debit' AND bt.category <> 'Refund/Reversal'";
  const statusFilter = includeNonCompleted
    ? ""
    : "AND COALESCE(bt.payment_status, 'completed') = 'completed'";

  const [rows] = await db.query(
    `SELECT bt.id, bt.user_id, bt.account_id, bt.external_transaction_id, bt.merchant,
            bt.amount, bt.currency, bt.transaction_date, bt.direction, bt.category,
            bt.source, bt.environment, bt.payment_rail, bt.payment_status,
            bt.upi_reference, bt.upi_reference_hash, bt.upi_vpa, bt.narration_summary,
            bt.recurring_classification, bt.merchant_needs_review, bt.extraction_confidence, bt.created_at,
            ba.bank_name, ba.masked_account_number, bc.provider, bc.status AS connection_status
     FROM bank_transactions bt
     JOIN bank_accounts ba ON ba.id = bt.account_id
     JOIN bank_connections bc ON bc.id = ba.connection_id
     WHERE bt.user_id = ?
       AND ${envFilter}
       ${directionFilter}
       ${statusFilter}
       AND (bc.status = 'Active' OR bt.source IN ('BANK_SANDBOX', 'BANK_STATEMENT'))
     ORDER BY bt.transaction_date DESC, bt.id DESC`,
    [userId]
  );

  if (!rows.length) return [];

  const { recurringCandidates } = await detectBankRecurringSummary(userId).catch(() => ({
    recurringCandidates: [],
  }));
  const candidateByKey = new Map(
    recurringCandidates.map((c) => [`${c.accountId}::${normalizeMerchantName(c.merchant)}`, c])
  );

  return rows.map((bt) => {
    const normMerch = normalizeMerchantName(bt.merchant);
    const isCredit = String(bt.direction || "").toUpperCase() === "CREDIT";
    const isRefund = isCredit && String(bt.category || "").toLowerCase().includes("refund");
    const dbStatus = String(bt.payment_status || (isRefund ? "refunded" : "completed")).toLowerCase();
    const candidate =
      !isCredit && dbStatus === "completed"
        ? candidateByKey.get(`${bt.account_id}::${normMerch}`) || null
        : null;
    const isPotentialRecurring = Boolean(
      !isCredit &&
        dbStatus === "completed" &&
        (bt.recurring_classification === "POTENTIAL_RECURRING" ||
          (candidate && ["Subscription", "Utility/Bill"].includes(candidate.category)))
    );
    return {
      id: `bank-${bt.id}`,
      user_id: bt.user_id,
      payment_type: "payment",
      service_name: bt.merchant,
      normalized_merchant: normMerch,
      amount: Number(bt.amount) || 0,
      currency: bt.currency || "INR",
      billing_cycle: isPotentialRecurring ? candidate?.detectedFrequency || null : null,
      next_billing_date: null,
      payment_date: bt.transaction_date,
      payment_id: bt.external_transaction_id,
      upi_reference: bt.upi_reference || bt.external_transaction_id || null,
      _upi_reference_hash: bt.upi_reference_hash || null,
      upi_vpa: bt.upi_vpa || null,
      narration_summary: bt.narration_summary || null,
      email_id: null,
      payment_rail: bt.payment_rail || "OTHER",
      source: bt.source || "BANK_SANDBOX",
      environment: bt.environment || "sandbox",
      recurring_classification: isPotentialRecurring ? "POTENTIAL_RECURRING" : null,
      is_potential_recurring: isPotentialRecurring,
      potential_recurring_cycle: isPotentialRecurring ? candidate?.detectedFrequency || null : null,
      potential_recurring_occurrences: isPotentialRecurring ? candidate?.occurrences || null : null,
      potential_recurring_confidence: isPotentialRecurring ? candidate?.confidence || null : null,
      category:
        dbStatus === "failed"
          ? "FAILED"
          : dbStatus === "pending"
          ? "PENDING"
          : isRefund || dbStatus === "refunded"
          ? "REFUND"
          : isCredit
          ? "CREDIT"
          : "PAYMENT",
      confidence: Number(
        (isPotentialRecurring && candidate?.confidence) ||
          bt.extraction_confidence ||
          (bt.merchant_needs_review ? 35 : 85)
      ),
      merchant_needs_review: Boolean(bt.merchant_needs_review),
      needs_review: Boolean(bt.merchant_needs_review),
      bank_name: bt.bank_name || null,
      masked_account_number: bt.masked_account_number || null,
      payment_status: dbStatus,
      transaction_direction: isCredit ? "CREDIT" : "DEBIT",
      subscription_status: isPotentialRecurring ? "potential_recurring" : null,
      metadata: {
        environment: bt.environment,
        bank_name: bt.bank_name,
        masked_account_number: bt.masked_account_number,
        direction: bt.direction,
        payment_rail: bt.payment_rail || "OTHER",
        upi_reference: bt.upi_reference || bt.external_transaction_id || null,
        upi_vpa: bt.upi_vpa || null,
        narration_summary: bt.narration_summary || null,
        recurring_classification: isPotentialRecurring ? "POTENTIAL_RECURRING" : null,
        bank_transaction_id: bt.id,
        bank_account_id: bt.account_id,
        bank_category: bt.category,
        provider: bt.provider,
        gmail_overlap_detected: Boolean(candidate?.gmailOverlapDetected),
      },
      created_at: bt.transaction_date || bt.created_at,
      gmail_account_email: null,
      gmail_connection_id: null,
      original_email_url: null,
      is_bank_transaction: true,
    };
  });
}

// ======================================================
// 1. DASHBOARD API
// ======================================================

router.get("/dashboard", authMiddleware, async (req, res) => {
  try {
    const userId = req.user.id;
    const {
      userRecord,
      isGmailConnected,
      hasSynced,
      activeGmailEmail,
      effectiveAccount,
      availableConnections,
      whereClause,
      params,
    } = await getAccountPaymentFilter(userId, req.query.account);

    // Fetch payments filtered strictly to completed transactions belonging to the active connected account + manual entries
    const [paymentRows] = await db.query(
      `
      SELECT
        id,
        user_id,
        payment_type,
        service_name,
        normalized_merchant,
        amount,
        currency,
        billing_cycle,
        next_billing_date,
        payment_date,
        payment_id,
        email_id,
        source,
        category,
        confidence,
        payment_status,
        transaction_direction,
        subscription_status,
        metadata,
        created_at,
        gmail_account_email,
        gmail_connection_id
      FROM payments
      WHERE ${whereClause}
        AND payment_status = 'completed'
        AND category IN ('SUBSCRIPTION', 'PAYMENT')
      ORDER BY created_at DESC
      `,
      params
    );

    const normalizedRows = paymentRows.map((p) => {
      const emailAccount = p.gmail_account_email || (p.source === "gmail" ? activeGmailEmail : null);
      return {
        ...p,
        amount: Number(p.amount) || 0,
        confidence: Number(p.confidence) || 0,
        original_email_url: p.source === "gmail" ? buildGmailMessageUrl(p.email_id, emailAccount) : null,
      };
    });

    const bankPaymentRows = await fetchBankTransactionPayments(userId);
    const bankAllRows = await fetchBankTransactionPayments(userId, { includeCredits: true, includeNonCompleted: true });
    const bankRefundCredits = bankAllRows.filter(
      (b) =>
        String(b.transaction_direction || "").toUpperCase() === "CREDIT" ||
        String(b.payment_status || "").toLowerCase() === "refunded" ||
        ["REFUND", "CREDIT"].includes(String(b.category || "").toUpperCase())
    );
    const bankNonCompleted = bankAllRows.filter((b) =>
      ["pending", "failed"].includes(String(b.payment_status || "").toLowerCase())
    );
    const [paymentCreditRows] = await db.query(
      `SELECT id, user_id, payment_type, service_name, normalized_merchant, amount, currency, billing_cycle, next_billing_date,
              payment_date, payment_id, email_id, source, category, confidence, payment_status,
              transaction_direction, subscription_status, metadata, created_at, gmail_account_email, gmail_connection_id
       FROM payments
       WHERE ${whereClause}
         AND (
           payment_status IN ('refunded', 'credit')
           OR category IN ('REFUND', 'REFUNDED', 'CREDIT')
           OR COALESCE(transaction_direction, 'DEBIT') = 'CREDIT'
         )
       ORDER BY created_at DESC`,
      params
    );
    const refundsAndCredits = [
      ...paymentCreditRows.map((p) => {
        const emailAccount = p.gmail_account_email || (p.source === "gmail" ? effectiveAccount : null);
        return {
          ...p,
          amount: Number(p.amount) || 0,
          confidence: Number(p.confidence) || 0,
          original_email_url: p.source === "gmail" ? buildGmailMessageUrl(p.email_id, emailAccount) : null,
        };
      }),
      ...bankRefundCredits,
    ].sort((a, b) => new Date(b.payment_date || b.created_at) - new Date(a.payment_date || a.created_at));
    const paymentHistory = mergeDuplicatePayments([...normalizedRows, ...bankPaymentRows]).sort(
      (a, b) => new Date(b.payment_date || b.created_at) - new Date(a.payment_date || a.created_at)
    );
    const rawSubscriptionGroups = groupSubscriptions(paymentHistory);

    // Synchronize subscription_groups with authoritative backend subscriptions table
    // so Dashboard, Analytics, AI Insights & Subscriptions share identical statuses and renewal types
    const authoritativeSubs = await getUserSubscriptions(userId, { account: req.query.account }).catch(() => []);
    const authByKey = new Map();
    for (const sub of authoritativeSubs) {
      const mKey = `${sub.normalized_merchant || normalizeMerchantName(sub.service_name)}|${sub.source || "unknown"}`;
      if (!authByKey.has(mKey)) authByKey.set(mKey, sub);
    }

    const subscriptionGroups = rawSubscriptionGroups.map((g) => {
      const normM = g.normalized_merchant || normalizeMerchantName(g.service_name);
      const match =
        authByKey.get(`${normM}|${g.primary_source || g.source || "gmail"}`) ||
        authoritativeSubs.find((s) => (s.normalized_merchant || normalizeMerchantName(s.service_name)) === normM);
      if (!match) {
        return {
          ...g,
          subscription_status: normalizeStatus(g.subscription_status),
          renewal_type: g.next_billing_date ? (g.renewal_type || "estimated") : "not_detected",
        };
      }
      return {
        ...g,
        subscription_status: normalizeStatus(match.subscription_status),
        billing_cycle: match.billing_cycle || g.billing_cycle || "unknown",
        next_billing_date: match.next_billing_date ?? g.next_billing_date ?? null,
        renewal_type: match.renewal_type || (match.next_billing_date ? "estimated" : "not_detected"),
        status_confidence: match.status_confidence ?? match.confidence ?? g.confidence,
        status_evidence: Array.isArray(match.status_evidence) ? match.status_evidence : [],
        evidence_summary: match.evidence_summary || null,
        sources: Array.isArray(match.sources) && match.sources.length ? match.sources : g.sources,
      };
    });

    const leakScore = computeLeakScore(subscriptionGroups);

    const summary = paymentHistory.reduce((totals, payment) => {
      const amount = Number(payment.amount) || 0;
      totals.total_payments += 1;
      totals.total_spending += amount;
      if (payment.category === "SUBSCRIPTION" || payment.payment_type === "subscription") {
        totals.total_subscriptions += amount;
        totals.subscription_count = (totals.subscription_count || 0) + 1;
      }
      return totals;
    }, {
      total_payments: 0,
      total_spending: 0,
      total_subscriptions: 0,
      subscription_count: 0,
    });

    const monthlySpending = Object.values(paymentHistory.reduce((months, payment) => {
      const paymentDate = new Date(payment.created_at || payment.payment_date);
      const month = `${paymentDate.getUTCFullYear()}-${String(paymentDate.getUTCMonth() + 1).padStart(2, "0")}`;
      months[month] ??= { month, total: 0 };
      months[month].total += Number(payment.amount) || 0;
      return months;
    }, {})).sort((a, b) => a.month.localeCompare(b.month));

    // ------------------------------------------
    // FX Base Currency & Multi-Currency Conversion
    // ------------------------------------------
    const requestedBase = req.query.base_currency || userRecord?.base_currency || "INR";
    const baseCurrency = normalizeCurrencyCode(requestedBase) || "INR";
    const userCustomCurrencies = await getUserCustomCurrencies(userId);
    const fxResult = await getExchangeRates(baseCurrency, userId);

    const rawDashboard = {
      summary,
      monthly_spending: monthlySpending,
      payment_history: paymentHistory,
      refunds_and_credits: mergeDuplicatePayments(refundsAndCredits),
      non_completed_payments: mergeDuplicatePayments(bankNonCompleted),
      subscription_groups: subscriptionGroups,
      leak_score: leakScore,
      user: userRecord || { email: req.user.email, name: "User", profile_picture: null, base_currency: baseCurrency },
      gmail_connected: isGmailConnected,
      has_synced: hasSynced,
      connected_email: activeGmailEmail,
      active_account: effectiveAccount,
      available_accounts: availableConnections.map((c) => ({
        id: c.id,
        email: c.email,
        is_active: Boolean(c.is_active),
        sync_status: c.sync_status,
        last_synced_at: c.last_synced_at,
      })),
    };

    const stripInternal = (row) => {
      if (!row || typeof row !== "object") return row;
      const { _upi_reference_hash, upi_reference_hash, upi_reference_encrypted, upi_vpa_encrypted, narration_summary_encrypted, ...safe } = row;
      return safe;
    };

    const enrichedDashboard = convertDashboardPortfolio(rawDashboard, baseCurrency, fxResult, userCustomCurrencies);
    const annotateTaxonomy = (item) => ({
      ...stripInternal(item),
      spending_category: resolveSpendingCategory(item),
      transaction_type: resolveTransactionType(item),
    });
    enrichedDashboard.payment_history = (enrichedDashboard.payment_history || []).map(annotateTaxonomy);
    if (Array.isArray(enrichedDashboard.refunds_and_credits)) {
      enrichedDashboard.refunds_and_credits = enrichedDashboard.refunds_and_credits.map(annotateTaxonomy);
    }
    if (Array.isArray(enrichedDashboard.non_completed_payments)) {
      enrichedDashboard.non_completed_payments = enrichedDashboard.non_completed_payments.map(annotateTaxonomy);
    }

    const crossSourceMatches = await getCrossSourceMatches(userId, { account: req.query.account }).catch(() => []);
    const dashboardAdditions = await buildTopCategoriesAndPrimaryInsight({
      convertedPayments: enrichedDashboard.payment_history || [],
      convertedGroups: enrichedDashboard.subscription_groups || [],
      authoritativeSubs,
      crossSourceMatches,
      baseCurrency,
      fxRates: fxResult?.success ? fxResult.rates : null,
      period: req.query.period || null,
    });

    res.json({
      ...enrichedDashboard,
      ...dashboardAdditions,
    });
  } catch (error) {
    console.error("Dashboard payment API error:", error.message);
    res.status(500).json({ error: "Failed to fetch payment dashboard" });
  }
});

// ======================================================
// 1B. DYNAMIC PAYMENT RAIL BREAKDOWN (FROM bank_transactions)
// ======================================================

router.get("/rail-breakdown", authMiddleware, async (req, res) => {
  try {
    const userId = req.user.id;
    const statusParam = String(req.query.status || "all").toLowerCase().trim();
    const allowedStatusFilters = new Set(["all", "completed", "pending", "failed", "refunded"]);
    if (!allowedStatusFilters.has(statusParam)) {
      return res.status(400).json({ error: "Invalid payment status filter." });
    }

    const allowSandbox = process.env.NODE_ENV !== "production" && isSandboxEnabled();
    const envFilter = allowSandbox
      ? "(bt.environment = 'live' OR (bt.environment = 'statement' AND bt.source = 'BANK_STATEMENT') OR (bt.environment = 'sandbox' AND bt.source = 'BANK_SANDBOX'))"
      : "(bt.environment = 'live' OR (bt.environment = 'statement' AND bt.source = 'BANK_STATEMENT'))";

    const [rows] = await db.query(
      `SELECT
         COALESCE(UPPER(NULLIF(bt.payment_rail, '')), 'OTHER') AS rail,
         COUNT(DISTINCT bt.transaction_hash) AS total_count,
         COUNT(DISTINCT CASE WHEN COALESCE(LOWER(bt.payment_status), 'completed') = 'completed' THEN bt.transaction_hash END) AS completed_count,
         COUNT(DISTINCT CASE WHEN LOWER(bt.payment_status) = 'pending' THEN bt.transaction_hash END) AS pending_count,
         COUNT(DISTINCT CASE WHEN LOWER(bt.payment_status) = 'failed' THEN bt.transaction_hash END) AS failed_count,
         COUNT(DISTINCT CASE WHEN LOWER(bt.payment_status) = 'refunded' OR bt.category = 'Refund/Reversal' THEN bt.transaction_hash END) AS refunded_count,
         COALESCE(SUM(CASE
           WHEN COALESCE(LOWER(bt.payment_status), 'completed') = 'completed'
             AND bt.direction = 'Debit'
             AND bt.category <> 'Refund/Reversal'
           THEN bt.amount ELSE 0 END), 0) AS completed_spending_amount,
         SUM(CASE WHEN bt.environment = 'sandbox' OR bt.source = 'BANK_SANDBOX' THEN 1 ELSE 0 END) AS sandbox_count,
         SUM(CASE WHEN (bt.environment = 'live' AND bt.source <> 'BANK_SANDBOX') OR (bt.environment = 'statement' AND bt.source = 'BANK_STATEMENT') THEN 1 ELSE 0 END) AS live_count,
         MAX(bc.last_synced_at) AS last_synced_at
       FROM bank_transactions bt
       JOIN bank_accounts ba ON ba.id = bt.account_id
       JOIN bank_connections bc ON bc.id = ba.connection_id
       WHERE bt.user_id = ?
         AND ${envFilter}
         AND (bc.status = 'Active' OR bt.source IN ('BANK_SANDBOX', 'BANK_STATEMENT'))
       GROUP BY rail`,
      [userId]
    );

    let totalAllTransactions = 0;
    let totalCompleted = 0;
    let totalPending = 0;
    let totalFailed = 0;
    let totalRefunded = 0;
    let totalSandbox = 0;
    let totalLive = 0;
    let latestSynced = null;

    const prepared = rows.map((r) => {
      const completed = Number(r.completed_count || 0);
      const pending = Number(r.pending_count || 0);
      const failed = Number(r.failed_count || 0);
      const refunded = Number(r.refunded_count || 0);
      const allCount = Number(r.total_count || 0);
      const sbx = Number(r.sandbox_count || 0);
      const liv = Number(r.live_count || 0);

      totalAllTransactions += allCount;
      totalCompleted += completed;
      totalPending += pending;
      totalFailed += failed;
      totalRefunded += refunded;
      totalSandbox += sbx;
      totalLive += liv;

      if (r.last_synced_at && (!latestSynced || new Date(r.last_synced_at) > new Date(latestSynced))) {
        latestSynced = r.last_synced_at;
      }

      const activeCount =
        statusParam === "completed"
          ? completed
          : statusParam === "pending"
          ? pending
          : statusParam === "failed"
          ? failed
          : statusParam === "refunded"
          ? refunded
          : allCount;

      return {
        rail: r.rail,
        transaction_count: activeCount,
        all_count: allCount,
        completed_count: completed,
        pending_count: pending,
        failed_count: failed,
        refunded_count: refunded,
        completed_spending_amount: Math.round((Number(r.completed_spending_amount || 0) + Number.EPSILON) * 100) / 100,
        sandbox_count: sbx,
        live_count: liv,
      };
    });

    const filteredRails = prepared
      .filter((r) => r.transaction_count > 0)
      .sort((a, b) => b.transaction_count - a.transaction_count);

    const denominator = filteredRails.reduce((s, r) => s + r.transaction_count, 0);
    const railsWithPct = filteredRails.map((r) => ({
      ...r,
      percentage: denominator > 0 ? Math.round((r.transaction_count / denominator) * 1000) / 10 : 0,
    }));

    if (railsWithPct.length > 0 && denominator > 0) {
      const sumTenths = railsWithPct.reduce((s, r) => s + Math.round(r.percentage * 10), 0);
      const diff = 1000 - sumTenths;
      if (diff !== 0) {
        railsWithPct[0].percentage = Math.round(Math.round(railsWithPct[0].percentage * 10) + diff) / 10;
      }
    }

    res.json({
      total_transactions: denominator,
      total_all_transactions: totalAllTransactions,
      status_counts: {
        completed: totalCompleted,
        pending: totalPending,
        failed: totalFailed,
        refunded: totalRefunded,
      },
      status_filter: statusParam,
      rails: railsWithPct,
      source_mode: {
        has_sandbox: allowSandbox && totalSandbox > 0,
        has_live: totalLive > 0,
        sandbox_count: allowSandbox ? totalSandbox : 0,
        live_count: totalLive,
        environment: process.env.NODE_ENV || "development",
      },
      last_synced_at: latestSynced,
    });
  } catch (error) {
    console.error("Failed to compute payment rail breakdown:", error.message);
    res.status(500).json({ error: "Failed to load payment rail breakdown." });
  }
});

// ======================================================
// 2. ALL PAYMENTS (WITH CATEGORY FILTERS & COUNTS)
// ======================================================

router.get("/", authMiddleware, async (req, res) => {
  try {
    const paymentFilter = await getAccountPaymentFilter(req.user.id, req.query.account);
    if (paymentFilter.invalidAccount) {
      return res.status(404).json({ error: "Selected Gmail account is not connected to this user." });
    }
    const { whereClause, params, effectiveAccount } = paymentFilter;
    const filterType = String(req.query.type || req.query.category || "all").toLowerCase();

    // Query valid completed debits as well as refunds & credits for transparent payment ledger visibility
    const [allPayments] = await db.query(
      `
      SELECT *
      FROM payments
      WHERE ${whereClause}
        AND (
          (payment_status = 'completed' AND category IN ('SUBSCRIPTION', 'PAYMENT'))
          OR payment_status IN ('refunded', 'credit')
          OR category IN ('REFUND', 'REFUNDED', 'CREDIT')
          OR COALESCE(transaction_direction, 'DEBIT') = 'CREDIT'
        )
      ORDER BY created_at DESC
      `,
      params
    );

    const bankRows = await fetchBankTransactionPayments(req.user.id, {
      includeCredits: true,
      includeNonCompleted: true,
    });
    const combinedAll = mergeDuplicatePayments([
      ...allPayments.map((p) => {
        const emailAccount = p.gmail_account_email || (p.source === "gmail" ? effectiveAccount : null);
        return {
          ...p,
          amount: Number(p.amount) || 0,
          confidence: Number(p.confidence) || 0,
          original_email_url: p.source === "gmail" ? buildGmailMessageUrl(p.email_id, emailAccount) : null,
        };
      }),
      ...bankRows,
    ])
      .map((item) => {
        const { _upi_reference_hash, upi_reference_hash, upi_reference_encrypted, upi_vpa_encrypted, narration_summary_encrypted, ...safe } = item;
        return {
          ...safe,
          spending_category: resolveSpendingCategory(safe),
          transaction_type: resolveTransactionType(safe),
        };
      })
      .sort((a, b) => new Date(b.payment_date || b.created_at) - new Date(a.payment_date || a.created_at));

    const isNonSpendingStatus = (p) =>
      String(p.transaction_direction || "").toUpperCase() === "CREDIT" ||
      ["refunded", "credit", "failed", "pending"].includes(String(p.payment_status || "").toLowerCase()) ||
      ["REFUND", "REFUNDED", "CREDIT", "FAILED", "PENDING"].includes(String(p.category || "").toUpperCase());

    const spendingPayments = combinedAll.filter((p) => !isNonSpendingStatus(p));
    const refundCreditPayments = combinedAll.filter(
      (p) =>
        String(p.transaction_direction || "").toUpperCase() === "CREDIT" ||
        String(p.payment_status || "").toLowerCase() === "refunded" ||
        ["REFUND", "REFUNDED", "CREDIT"].includes(String(p.category || "").toUpperCase())
    );

    const railFilter = String(req.query.rail || "all").toUpperCase().trim();
    const statusFilterParam = String(req.query.status || "all").toLowerCase().trim();

    const counts = {
      total: spendingPayments.length,
      all_entries: combinedAll.length,
      subscription: spendingPayments.filter((p) => p.category === "SUBSCRIPTION" || p.payment_type === "subscription").length,
      potential_recurring: spendingPayments.filter((p) => p.is_potential_recurring || p.recurring_classification === "POTENTIAL_RECURRING").length,
      refund_credit: refundCreditPayments.length,
    };

    let filteredPayments = combinedAll;
    if (filterType === "subscription" || filterType === "recurring") {
      filteredPayments = spendingPayments.filter((p) => p.category === "SUBSCRIPTION" || p.payment_type === "subscription");
    } else if (filterType === "potential_recurring") {
      filteredPayments = spendingPayments.filter((p) => p.is_potential_recurring || p.recurring_classification === "POTENTIAL_RECURRING");
    } else if (filterType === "refund" || filterType === "credit" || filterType === "refund_credit") {
      filteredPayments = refundCreditPayments;
    }

    if (railFilter && railFilter !== "ALL") {
      filteredPayments = filteredPayments.filter(
        (p) => String(p.payment_rail || p.metadata?.payment_rail || "OTHER").toUpperCase() === railFilter
      );
    }

    if (statusFilterParam && statusFilterParam !== "all") {
      filteredPayments = filteredPayments.filter(
        (p) => String(p.payment_status || "completed").toLowerCase() === statusFilterParam
      );
    }

    res.json({
      payments: filteredPayments,
      counts,
      active_account: effectiveAccount,
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Failed to fetch payments" });
  }
});

// ======================================================
// 3. CREATE MANUAL PAYMENT / SUBSCRIPTION
// ======================================================

router.post("/", authMiddleware, async (req, res) => {
  try {
    const {
      service_name,
      amount,
      currency = "INR",
      billing_cycle = "monthly",
      next_billing_date,
      payment_type = "subscription",
      category = "General",
    } = req.body;

    if (!service_name || amount === undefined || amount === null || amount === "") {
      return res.status(400).json({ error: "Service name and amount are required." });
    }

    const numericAmount = parseFloat(amount);
    if (isNaN(numericAmount) || numericAmount <= 0) {
      return res.status(400).json({ error: "Please provide a valid positive amount." });
    }

    const trimmedName = service_name.trim();
    const normalizedMerchant = normalizeMerchantName(trimmedName);
    const sourceId = req.body.source_id
      ? String(req.body.source_id).trim()
      : `manual_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;
    const metadata = JSON.stringify({
      raw_service_name: trimmedName,
      created_via: "manual_entry",
      category: category || "General",
      created_at: new Date().toISOString(),
    });

    const isSubscription = payment_type === "subscription" || category === "SUBSCRIPTION";
    const paymentTypeValue = isSubscription ? "subscription" : "payment";
    const classificationCategory = isSubscription ? "SUBSCRIPTION" : "PAYMENT";

    if (isSubscription) {
      const ingested = await ingestSubscription(
        "manual",
        {
          service_name: trimmedName,
          amount: numericAmount,
          currency: String(currency || "INR").toUpperCase(),
          billing_cycle: billing_cycle || "monthly",
          next_billing_date: next_billing_date || null,
          payment_type: "subscription",
          category: category || "General",
          source_id: sourceId,
        },
        req.user.id
      );

      return res.status(201).json({
        success: true,
        message: "Subscription added successfully.",
        id: ingested.payment_id || ingested.id,
        subscription_id: ingested.subscription_id,
        category: classificationCategory,
        payment_type: paymentTypeValue,
      });
    }

    const [result] = await db.query(
      `INSERT INTO payments (
        user_id, payment_type, service_name, normalized_merchant, amount, currency,
        billing_cycle, next_billing_date, payment_date, created_at,
        source, source_id, category, confidence, payment_status, subscription_status, metadata
      ) VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, NOW(), NOW(), 'manual', ?, ?, 100, 'completed', 'active', ?)`,
      [
        req.user.id,
        paymentTypeValue,
        trimmedName,
        normalizedMerchant,
        numericAmount,
        String(currency || "INR").toUpperCase(),
        sourceId,
        classificationCategory,
        metadata,
      ]
    );

    res.status(201).json({
      success: true,
      message: "Payment recorded successfully.",
      id: result.insertId,
      category: classificationCategory,
      payment_type: paymentTypeValue,
    });
  } catch (error) {
    console.error("Error creating manual payment:", error);
    res.status(500).json({ error: "Failed to add payment." });
  }
});

router.put("/:id", authMiddleware, async (req, res) => {
  const id = req.params.id;
  const userId = req.user.id;
  const body = req.body || {};
  const validDate = (value) => {
    if (value === null || value === "") return null;
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : undefined;
  };
  if (body.amount !== undefined && (!Number.isFinite(Number(body.amount)) || Number(body.amount) <= 0)) return res.status(400).json({ error: "Payment amount must be greater than zero." });
  if (body.currency !== undefined && !/^[A-Za-z]{3}$/.test(String(body.currency))) return res.status(400).json({ error: "Enter a valid 3-letter currency code." });
  const paymentDate = body.payment_date === undefined ? undefined : validDate(body.payment_date);
  const renewal = body.next_billing_date === undefined ? undefined : validDate(body.next_billing_date);
  if (paymentDate === undefined || renewal === undefined) return res.status(400).json({ error: "Enter valid payment dates." });
  const allowedTypes = new Set(["subscription", "payment", "unclassified"]);
  const allowedStatuses = new Set(["completed", "pending", "failed", "refunded", "needs_review", "trial"]);
  const allowedCycles = new Set(["daily", "weekly", "monthly", "quarterly", "yearly", "half-yearly"]);
  if (body.payment_type !== undefined && !allowedTypes.has(String(body.payment_type).toLowerCase())) return res.status(400).json({ error: "Choose a valid payment type." });
  if (body.payment_status !== undefined && !allowedStatuses.has(String(body.payment_status).toLowerCase())) return res.status(400).json({ error: "Choose a valid payment status." });
  if (body.billing_cycle !== undefined && body.billing_cycle !== null && !allowedCycles.has(String(body.billing_cycle).toLowerCase())) return res.status(400).json({ error: "Choose a valid billing cycle." });
  if (body.service_name !== undefined && !String(body.service_name).trim()) return res.status(400).json({ error: "Merchant name cannot be empty." });
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query("SELECT * FROM payments WHERE id = ? AND user_id = ? FOR UPDATE", [id, userId]);
    if (!rows.length) { await connection.rollback(); return res.status(404).json({ error: "Payment not found." }); }
    const payment = rows[0];
    const updates = {};
    if (body.service_name !== undefined) updates.service_name = String(body.service_name).trim().slice(0, 255);
    for (const key of ["amount", "currency", "billing_cycle", "payment_type", "payment_status", "category"]) if (body[key] !== undefined) updates[key] = key === "amount" ? Number(body[key]) : key === "currency" ? String(body[key]).toUpperCase() : body[key] === null ? null : String(body[key]).toLowerCase();
    if (paymentDate !== undefined) updates.payment_date = paymentDate ? `${paymentDate} 12:00:00` : null;
    if (renewal !== undefined) updates.next_billing_date = renewal;
    if (body.payment_type !== undefined && body.category === undefined) updates.category = updates.payment_type === "subscription" ? "SUBSCRIPTION" : "PAYMENT";
    if (body.payment_status !== undefined && body.category === undefined && updates.payment_status === "refunded") updates.category = "REFUND";
    const metadata = withUserCorrections(payment.metadata, payment, updates);
    if (body.notes !== undefined) metadata.notes = String(body.notes).slice(0, 2000);
    const sql = []; const params = [];
    for (const [field, value] of Object.entries(updates)) {
      if (field === "service_name") { sql.push("service_name = ?", "normalized_merchant = ?"); params.push(value, normalizeMerchantName(value)); }
      else { sql.push(`${field} = ?`); params.push(value); }
    }
    if (body.notes !== undefined || Object.keys(updates).length) { sql.push("metadata = ?"); params.push(JSON.stringify(metadata)); }
    if (!sql.length) { await connection.rollback(); return res.status(400).json({ error: "No fields provided to update." }); }
    params.push(id, userId);
    await connection.query(`UPDATE payments SET ${sql.join(", ")} WHERE id = ? AND user_id = ?`, params);

    if (payment.source_id && (updates.payment_type === "subscription" || payment.payment_type === "subscription")) {
      const [subs] = await connection.query("SELECT * FROM subscriptions WHERE user_id = ? AND source = ? AND source_id = ? FOR UPDATE", [userId, payment.source, payment.source_id]);
      if (subs.length) {
        const sub = subs[0];
        const linked = {};
        for (const key of ["service_name", "amount", "currency", "billing_cycle", "next_billing_date"]) if (updates[key] !== undefined) linked[key] = updates[key];
        if (updates.payment_status && ["cancelled", "paused", "expired"].includes(updates.payment_status)) linked.status = updates.payment_status;
        const subMeta = withUserCorrections(sub.metadata, sub, linked);
        if (body.notes !== undefined) subMeta.notes = String(body.notes).slice(0, 2000);
        const subSql = []; const subParams = [];
        for (const [field, value] of Object.entries(linked)) {
          if (field === "service_name") { subSql.push("service_name = ?", "normalized_merchant = ?"); subParams.push(value, normalizeMerchantName(value)); }
          else { subSql.push(`${field} = ?`); subParams.push(value); }
        }
        subSql.push("metadata = ?", "updated_at = NOW()"); subParams.push(JSON.stringify(subMeta), sub.id, userId);
        await connection.query(`UPDATE subscriptions SET ${subSql.join(", ")} WHERE id = ? AND user_id = ?`, subParams);
      }
    }
    const smsMeta = parseObject(payment.metadata);
    if (smsMeta.sms_import_id) {
      const [imports] = await connection.query("SELECT extracted_data, original_extracted_data, field_corrections FROM sms_imports WHERE id = ? AND user_id = ? FOR UPDATE", [smsMeta.sms_import_id, userId]);
      if (imports.length) {
        const imp = imports[0]; const extracted = parseObject(imp.extracted_data); const original = parseObject(imp.original_extracted_data || imp.extracted_data); const corrections = parseObject(imp.field_corrections);
        const map = { service_name: "merchant_name", amount: "amount", currency: "currency", payment_date: "transaction_date", payment_type: "transaction_type", payment_status: "status", billing_cycle: "billing_cycle", next_billing_date: "next_renewal_date" };
        const display = { subscription: "Subscription", payment: "Payment", unclassified: "Unknown", completed: "Successful", pending: "Pending", failed: "Failed", refunded: "Refunded", needs_review: "Unknown" };
        for (const [field, extractedKey] of Object.entries(map)) if (updates[field] !== undefined) {
          const value = updates[field];
          extracted[extractedKey] = field === "payment_date" || field === "next_billing_date" ? (value ? String(value).slice(0, 10) : "") : display[value] || value;
          corrections[extractedKey] = { original: original[extractedKey] ?? null, corrected: extracted[extractedKey], source: "user", corrected_at: new Date().toISOString() };
        }
        if (body.notes !== undefined) extracted.notes = metadata.notes;
        await connection.query("UPDATE sms_imports SET extracted_data = ?, field_corrections = ? WHERE id = ? AND user_id = ?", [JSON.stringify(extracted), JSON.stringify(corrections), smsMeta.sms_import_id, userId]);
      }
    }
    await connection.commit();
    return res.json({ success: true, message: "Payment updated successfully." });
  } catch (error) {
    await connection.rollback();
    console.error("Failed to update payment:", error.message);
    return res.status(500).json({ error: "Failed to update payment." });
  } finally { connection.release(); }
});

router.delete("/:id", authMiddleware, async (req, res) => {
  try {
    const [result] = await db.query(
      "DELETE FROM payments WHERE id = ? AND user_id = ?",
      [req.params.id, req.user.id]
    );
    if (!result.affectedRows) return res.status(404).json({ error: "Subscription not found." });
    res.json({ success: true, message: "Subscription deleted successfully." });
  } catch (error) {
    res.status(500).json({ error: "Failed to delete subscription." });
  }
});

router.patch("/:id/ignore", authMiddleware, async (req, res) => {
  try {
    const [result] = await db.query(
      "UPDATE payments SET ignored_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ? AND ignored_at IS NULL",
      [req.params.id, req.user.id],
    );
    if (!result.affectedRows) return res.status(404).json({ error: "Payment not found." });
    res.json({ message: "Payment ignored." });
  } catch (error) {
    res.status(500).json({ error: "Unable to ignore payment." });
  }
});

router.patch("/:id/subscription-status", authMiddleware, async (req, res) => {
  const allowed = ["active", "upcoming", "cancelled", "expired", "paused", "unknown"];
  const status = String(req.body?.status || "").toLowerCase();
  if (!allowed.includes(status)) return res.status(400).json({ error: "Invalid subscription status." });
  try {
    const [result] = await db.query(
      "UPDATE payments SET subscription_status = ? WHERE id = ? AND user_id = ? AND payment_type = 'subscription'",
      [status, req.params.id, req.user.id],
    );
    if (!result.affectedRows) return res.status(404).json({ error: "Subscription not found." });
    res.json({ message: "Subscription status updated.", status, updatedCount: result.affectedRows });
  } catch {
    res.status(500).json({ error: "Unable to update subscription status." });
  }
});

// ======================================================
// 4. PAYMENT SUMMARY
// ======================================================

router.get("/summary", authMiddleware, async (req, res) => {
  try {
    const paymentFilter = await getAccountPaymentFilter(req.user.id, req.query.account);
    if (paymentFilter.invalidAccount) {
      return res.status(404).json({ error: "Selected Gmail account is not connected to this user." });
    }
    const { whereClause, params } = paymentFilter;
    const [rows] = await db.query(
      `
      SELECT id, user_id, payment_type, service_name, normalized_merchant, amount, currency,
             payment_date, created_at, source, payment_id, email_id, category, payment_status,
             transaction_direction, gmail_account_email, gmail_connection_id, metadata
      FROM payments
      WHERE ${whereClause}
        AND payment_status = 'completed'
        AND category IN ('SUBSCRIPTION', 'PAYMENT')
        AND COALESCE(transaction_direction, 'DEBIT') <> 'CREDIT'
      `,
      params
    );

    const bankRows = await fetchBankTransactionPayments(req.user.id);
    const combinedCompleted = mergeDuplicatePayments([...rows, ...bankRows]);

    const [userRows] = await db.query("SELECT base_currency FROM users WHERE id = ?", [req.user.id]);
    const requestedBase = req.query.base_currency || userRows[0]?.base_currency || "INR";
    const baseCurrency = normalizeCurrencyCode(requestedBase) || "INR";
    const fxResult = await getExchangeRates(baseCurrency, req.user.id);

    const summary = combinedCompleted.reduce(
      (totals, p) => {
        const origAmount = Number(p.amount) || 0;
        const origCurrency = normalizeCurrencyCode(p.currency) || "INR";
        const conv = convertAmount(origAmount, origCurrency, baseCurrency, fxResult?.rates);
        const effectiveAmount = conv.is_converted ? conv.converted_amount : (origCurrency === baseCurrency ? origAmount : 0);

        totals.total_payments += 1;
        totals.total_spending += effectiveAmount;
        if (p.payment_type === "subscription" || p.category === "SUBSCRIPTION") {
          totals.total_subscriptions += effectiveAmount;
        }
        if (p.is_potential_recurring || p.recurring_classification === "POTENTIAL_RECURRING") {
          totals.potential_recurring_count += 1;
          totals.potential_recurring_spending += effectiveAmount;
        }
        return totals;
      },
      {
        total_payments: 0,
        total_spending: 0,
        total_subscriptions: 0,
        potential_recurring_count: 0,
        potential_recurring_spending: 0,
      }
    );

    summary.total_spending = Math.round((summary.total_spending + Number.EPSILON) * 100) / 100;
    summary.total_subscriptions = Math.round((summary.total_subscriptions + Number.EPSILON) * 100) / 100;
    summary.potential_recurring_spending = Math.round((summary.potential_recurring_spending + Number.EPSILON) * 100) / 100;
    summary.base_currency = baseCurrency;

    res.json({
      summary,
      base_currency: baseCurrency,
      is_converted: Boolean(fxResult?.success),
      rate_date: fxResult?.rate_date || null,
      source: fxResult?.source || null,
      is_stale: Boolean(fxResult?.is_stale),
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Failed to fetch payment summary" });
  }
});

// ======================================================
// 5. SUBSCRIPTIONS
// ======================================================

router.get("/subscriptions", authMiddleware, async (req, res) => {
  try {
    const paymentFilter = await getAccountPaymentFilter(req.user.id, req.query.account);
    if (paymentFilter.invalidAccount) {
      return res.status(404).json({ error: "Selected Gmail account is not connected to this user." });
    }
    const { whereClause, params } = paymentFilter;
    const [subscriptions] = await db.query(
      `
      SELECT *
      FROM payments
      WHERE ${whereClause}
        AND payment_status = 'completed'
        AND payment_type = 'subscription'
        AND category = 'SUBSCRIPTION'
      ORDER BY created_at DESC
      `,
      params
    );

    const normalized = subscriptions.map((p) => {
      const emailAccount = p.gmail_account_email || (p.source === "gmail" ? req.query.account : null);
      return {
        ...p,
        amount: Number(p.amount) || 0,
        original_email_url: p.source === "gmail" ? buildGmailMessageUrl(p.email_id, emailAccount) : null,
      };
    });

    res.json({ subscriptions: normalized });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: "Failed to fetch subscriptions" });
  }
});

// ======================================================
// 6. GET DIRECT ORIGINAL GMAIL MESSAGE REFERENCE
// ======================================================

router.get("/:id/original-email", authMiddleware, async (req, res) => {
  try {
    const paymentId = req.params.id;
    const userId = req.user.id;
    const accountFilter = await getAccountPaymentFilter(userId, req.query.account);
    if (accountFilter.invalidAccount) {
      return res.status(404).json({ error: "Selected Gmail account is not connected to this user." });
    }
    const scopedSql = accountFilter.sourceScopeSql.replace(
      /\b(source|gmail_connection_id|gmail_account_email)\b/g,
      "p.$1"
    );

    // Verify both user ownership and the selected Gmail mailbox scope.
    const [rows] = await db.query(
      `SELECT p.id, p.user_id, p.service_name, p.source, p.email_id, p.gmail_account_email, p.gmail_connection_id,
              gc.email AS connection_email, u.gmail_email
       FROM payments p
       LEFT JOIN gmail_connections gc ON p.gmail_connection_id = gc.id
       LEFT JOIN users u ON p.user_id = u.id
       WHERE p.user_id = ? AND (${scopedSql}) AND p.id = ?`,
      [userId, ...accountFilter.sourceScopeParams, paymentId]
    );

    if (!rows.length) {
      return res.status(404).json({ error: "Payment not found." });
    }

    const payment = rows[0];

    // Non-Gmail sources (manual, google_play, apple_app_store) have no Gmail references
    if (payment.source !== "gmail") {
      return res.json({
        available: false,
        is_fallback_inbox: false,
        message: "Email unavailable: No original Gmail message reference for non-Gmail payment.",
        url: null,
      });
    }

    // Resolve target account email context strictly from connected Gmail mailbox, never from login account
    const targetAccountEmail =
      payment.gmail_account_email || payment.connection_email || payment.gmail_email || null;

    // Never send users to a generic inbox when the exact source message is unavailable.
    if (!isValidGmailMessageId(payment.email_id)) {
      return res.json({
        available: false,
        is_fallback_inbox: false,
        message: "Original Gmail message unavailable: no valid message ID was recorded.",
        payment_id: payment.id,
        service_name: payment.service_name,
        message_id: null,
        account_email: targetAccountEmail,
        url: null,
      });
    }

    const url = buildGmailMessageUrl(payment.email_id, targetAccountEmail, payment.gmail_connection_id);

    res.json({
      available: true,
      is_fallback_inbox: false,
      payment_id: payment.id,
      service_name: payment.service_name,
      message_id: payment.email_id,
      account_email: targetAccountEmail,
      url,
    });
  } catch (error) {
    console.error("Error fetching original email reference:", error);
    res.status(500).json({ error: "Failed to fetch original email reference." });
  }
});

router.fetchBankTransactionPayments = fetchBankTransactionPayments;
module.exports = router;

