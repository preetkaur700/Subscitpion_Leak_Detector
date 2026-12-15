const VALID_PERIODS = new Set(["7", "30", "3", "6", "12", "all"]);

function normalizePeriod(value) {
  const period = String(value || "30");
  return VALID_PERIODS.has(period) ? period : "30";
}

function toIsoDate(value) {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  const text = String(value).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : null;
}

function daysBetween(start, end) {
  const a = Date.parse(`${start}T00:00:00Z`);
  const b = Date.parse(`${end}T00:00:00Z`);
  return Number.isFinite(a) && Number.isFinite(b) ? Math.max(1, Math.floor((b - a) / 86400000) + 1) : 1;
}

function classifyUsage({ trackingEnabled, activeDays = 0, periodDays = 30 }) {
  if (!trackingEnabled) return "Usage Data Unavailable";
  const days = Math.max(0, Number(activeDays) || 0);
  if (!days) return "No Activity Recorded";
  const ratio = days / Math.max(1, Number(periodDays) || 1);
  if (ratio >= 0.5) return "Frequently Used";
  if (ratio >= 0.2) return "Occasionally Used";
  return "Rarely Used";
}

function monthlyCost(amount, billingCycle, customIntervalDays) {
  const value = Number(amount) || 0;
  const cycle = String(billingCycle || "unknown").toLowerCase();
  if (cycle === "daily") return value * (365 / 12);
  if (cycle === "weekly") return value * (52 / 12);
  if (cycle.includes("biweekly") || cycle.includes("bi-weekly") || cycle.includes("fortnight")) return value * (26 / 12);
  if (cycle.includes("half") || cycle.includes("semi") || cycle.includes("biannual")) return value / 6;
  if (cycle.includes("year") || cycle.includes("annual")) return value / 12;
  if (cycle.includes("quarter")) return value / 3;
  if (cycle === "custom" && Number(customIntervalDays) > 0) return value * (365 / Number(customIntervalDays)) / 12;
  if (cycle.includes("month")) return value;
  return null;
}

function safeJson(value) {
  if (!value) return {};
  if (typeof value === "object") return value;
  try { return JSON.parse(value); } catch { return {}; }
}

function mapSubscription(row, usage, { period, today }) {
  const metadata = safeJson(row.metadata);
  const periodStart = period === "all"
    ? (toIsoDate(usage?.tracking_started_at) || today)
    : null;
  const periodDays = period === "all"
    ? Math.max(7, daysBetween(periodStart, today))
    : period === "3" ? 90 : period === "6" ? 183 : period === "12" ? 365 : Number(period);
  const activeDays = Math.max(0, Number(usage?.active_days) || 0);
  const trackingEnabled = Boolean(usage?.tracking_enabled);
  const usageStatus = classifyUsage({ trackingEnabled, activeDays, periodDays });
  const source = trackingEnabled ? (usage?.source || "manual") : null;
  const cost = monthlyCost(row.amount, row.billing_cycle, metadata.custom_interval_days);
  const eligibleCostPerDay = trackingEnabled && activeDays >= 2 && cost !== null
    ? Number((cost * (periodDays / 30.4375) / activeDays).toFixed(2))
    : null;

  return {
    id: Number(row.id),
    service_name: row.service_name,
    amount: Number(row.amount) || 0,
    currency: row.currency || "INR",
    billing_cycle: row.billing_cycle || "unknown",
    monthly_cost: cost,
    yearly_cost: cost === null ? null : cost * 12,
    next_renewal_date: toIsoDate(row.next_billing_date),
    status: String(row.status || "needs_verification").toLowerCase(),
    category: metadata.merchant_category || metadata.category || row.category || "Other",
    source: row.source || null,
    usage_status: usageStatus,
    usage_frequency: trackingEnabled
      ? (activeDays ? `${activeDays} active day${activeDays === 1 ? "" : "s"} in period` : "No activity logged in period")
      : "Unavailable",
    active_days: activeDays,
    usage_period_days: periodDays,
    last_activity_date: toIsoDate(usage?.last_activity_date),
    tracking_enabled: trackingEnabled,
    usage_data_source: trackingEnabled ? (source === "manual" || source === "user_reported" ? "Manually recorded" : "Authorized service activity") : null,
    usage_confidence: trackingEnabled ? "Self-reported · not independently verified" : "No activity source connected",
    cost_per_active_day: eligibleCostPerDay,
  };
}

function createUsageAnalyticsService(db) {
  return {
    async getAnalytics(userId, requestedPeriod = "30", now = new Date()) {
      const period = normalizePeriod(requestedPeriod);
      const today = now.toISOString().slice(0, 10);
      const fixedDays = period === "3" ? 90 : period === "6" ? 183 : period === "12" ? 365 : period === "all" ? null : Number(period);
      const start = fixedDays ? new Date(now.getTime() - (fixedDays - 1) * 86400000).toISOString().slice(0, 10) : "1900-01-01";

      const [subscriptions] = await db.query(
        `SELECT id, user_id, service_name, amount, currency, billing_cycle,
                next_billing_date, status, source, category, metadata
         FROM subscriptions
         WHERE user_id = ?
           AND status NOT IN ('pending', 'failed', 'unpaid', 'refunded')
           ${process.env.NODE_ENV === "production" ? "AND source <> 'BANK_SANDBOX'" : ""}
         ORDER BY service_name ASC, id ASC`,
        [userId]
      );

      const [usageRows] = await db.query(
        `SELECT t.subscription_id, t.source, t.created_at AS tracking_started_at,
                MAX(e.activity_date) AS last_activity_date,
                COUNT(DISTINCT CASE WHEN e.activity_date BETWEEN ? AND ? THEN e.activity_date END) AS active_days
         FROM subscription_usage_tracking t
         LEFT JOIN subscription_usage_events e
           ON e.tracking_id = t.id AND e.user_id = t.user_id
         WHERE t.user_id = ? AND t.enabled = 1
         GROUP BY t.subscription_id, t.source, t.created_at`,
        [start, today, userId]
      );

      const usageBySubscription = new Map(usageRows.map((row) => [Number(row.subscription_id), {
        ...row,
        tracking_enabled: true,
      }]));
      const rows = subscriptions.map((row) => mapSubscription(row, usageBySubscription.get(Number(row.id)), { period, today }));

      return {
        period,
        period_start: fixedDays ? start : null,
        period_end: today,
        subscriptions: rows,
      };
    },

    async enableManualTracking(userId, subscriptionId) {
      const [owned] = await db.query(
        "SELECT id FROM subscriptions WHERE id = ? AND user_id = ? LIMIT 1",
        [subscriptionId, userId]
      );
      if (!owned.length) return null;
      await db.query(
        `INSERT INTO subscription_usage_tracking (user_id, subscription_id, source, enabled)
         VALUES (?, ?, 'manual', 1)
         ON DUPLICATE KEY UPDATE enabled = 1`,
        [userId, subscriptionId]
      );
      const [rows] = await db.query(
        "SELECT id FROM subscription_usage_tracking WHERE user_id = ? AND subscription_id = ? AND source = 'manual' LIMIT 1",
        [userId, subscriptionId]
      );
      return rows[0] || null;
    },

    async recordActivity(userId, subscriptionId, payload) {
      const [tracking] = await db.query(
        `SELECT t.id FROM subscription_usage_tracking t
         INNER JOIN subscriptions s ON s.id = t.subscription_id AND s.user_id = t.user_id
         WHERE t.user_id = ? AND t.subscription_id = ? AND t.source = 'manual' AND t.enabled = 1
         LIMIT 1`,
        [userId, subscriptionId]
      );
      if (!tracking.length) return null;
      const [result] = await db.query(
        `INSERT INTO subscription_usage_events (tracking_id, user_id, activity_date)
         VALUES (?, ?, ?)`,
        [tracking[0].id, userId, payload.activity_date]
      );
      return { id: result.insertId };
    },
  };
}

module.exports = {
  VALID_PERIODS,
  normalizePeriod,
  classifyUsage,
  monthlyCost,
  mapSubscription,
  createUsageAnalyticsService,
};
