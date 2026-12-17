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

function classifyUsage({ trackingEnabled, activeMinutes = 0, coverageDays = 0, noUsage24Hours = false }) {
  if (!trackingEnabled) return "Unknown";
  const minutes = Math.max(0, Number(activeMinutes) || 0);
  if (minutes >= 300) return "Frequently Used";
  if (minutes >= 60) return "Moderately Used";
  if (minutes > 0) return "Rarely Used";
  if (Number(coverageDays) >= 30) return "Potentially Unused";
  return noUsage24Hours ? "No Usage Detected in the Last 24 Hours" : "Collecting Usage Data";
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

function legacyGmailDuplicateKey(row) {
  const metadata = safeJson(row.metadata, {});
  const normalizedMerchant = String(row.normalized_merchant || "").trim();
  if (String(row.source || "").toLowerCase() !== "gmail" || !normalizedMerchant || normalizedMerchant === "unknown") {
    return null;
  }

  const scope = row.gmail_connection_id || String(row.gmail_account_email || "unassigned").toLowerCase();
  const planDiscriminator = String(
    row.provider_subscription_id || row.plan_name || metadata.plan_name ||
    `${Math.round(Number(row.amount) || 0)}|${row.currency || "INR"}|${row.billing_cycle || "unknown"}`
  ).toLowerCase().trim();
  return `${row.user_id}|${scope}|${normalizedMerchant}|${planDiscriminator}`;
}

function gmailDuplicateScore(row) {
  const metadata = safeJson(row.metadata, {});
  const paymentDateScore = row.last_payment_date ? new Date(row.last_payment_date).getTime() / 1e13 : 0;
  return (String(row.status || "").toLowerCase() === "active" ? 2 : 0) +
    (metadata.plan_name ? 1 : 0) + paymentDateScore;
}

function deduplicateLegacyGmailRows(rows = []) {
  const deduplicated = [];
  const groupIndexes = new Map();

  for (const row of rows) {
    const key = legacyGmailDuplicateKey(row);
    if (!key || !groupIndexes.has(key)) {
      if (key) groupIndexes.set(key, deduplicated.length);
      deduplicated.push({ ...row, duplicate_ids: [] });
      continue;
    }

    const index = groupIndexes.get(key);
    const existing = deduplicated[index];
    const duplicateIds = [...existing.duplicate_ids, Number(row.id), ...(row.duplicate_ids || [])].filter(Number.isFinite);
    const keeper = gmailDuplicateScore(row) > gmailDuplicateScore(existing) ? row : existing;
    deduplicated[index] = { ...keeper, duplicate_ids: [...new Set(duplicateIds.filter((id) => id !== Number(keeper.id)))] };
  }

  return deduplicated;
}

function mapSubscription(row, usage, { period, today }) {
  const metadata = safeJson(row.metadata);
  const periodStart = period === "all"
    ? (toIsoDate(usage?.tracking_started_at) || today)
    : null;
  const periodDays = period === "all"
    ? Math.max(7, daysBetween(periodStart, today))
    : period === "3" ? 90 : period === "6" ? 183 : period === "12" ? 365 : Number(period);
  const manualRecord = usage?.source === "manual" && usage?.manual_usage_days != null;
  const activeDays = Math.max(0, Number(manualRecord ? usage.manual_usage_days : usage?.active_days) || 0);
  const trackingEnabled = Boolean(usage?.tracking_enabled);
  const coverageDays = manualRecord ? 0 : Number(usage?.coverage_days) || 0;
  const activeMinutes30 = Number(usage?.active_minutes_30) || 0;
  const trackingStartedAt = usage?.enabled_since || usage?.tracking_started_at;
  const noUsage24Hours = coverageDays > 0 && Boolean(trackingStartedAt && new Date(trackingStartedAt).getTime() <= Date.now() - 24 * 60 * 60 * 1000);
  const usageStatus = manualRecord
    ? "Manually Reported"
    : classifyUsage({ trackingEnabled, activeMinutes: activeMinutes30, coverageDays, noUsage24Hours });
  const source = trackingEnabled ? (usage?.source || "browser_extension") : null;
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
    duplicate_ids: row.duplicate_ids || [],
    source: row.source || null,
    usage_status: usageStatus,
    usage_frequency: trackingEnabled
      ? (activeDays ? `${activeDays} ${manualRecord ? "reported" : "detected"} active day${activeDays === 1 ? "" : "s"} in period` : manualRecord ? "No usage reported in the last 30 days" : `No detected activity; ${coverageDays}/30 observed days`)
      : "Automatic tracker not connected",
    active_days: activeDays,
    active_days_30: manualRecord ? activeDays : Number(usage?.active_days_30) || 0,
    total_usage_days: Number(usage?.total_usage_days) || 0,
    active_minutes: Number(usage?.active_minutes) || 0,
    active_minutes_30: activeMinutes30,
    tracking_coverage_days: coverageDays,
    tracking_started_at: toIsoDate(trackingStartedAt),
    usage_period_days: periodDays,
    last_activity_date: toIsoDate(manualRecord ? usage.manual_last_used_date : usage?.last_activity_date),
    last_activity_at: manualRecord ? null : usage?.last_activity_at || null,
    tracking_enabled: trackingEnabled,
    usage_data_source: manualRecord ? "Manually confirmed" : trackingEnabled ? "SubSense AI browser extension" : null,
    usage_confidence: manualRecord ? `User reported ${activeDays} usage day${activeDays === 1 ? "" : "s"} in the last 30 days` : trackingEnabled ? "Detected active tab time on supported service domains" : "No activity source connected",
    manual_usage: Boolean(manualRecord),
    manual_updated_at: manualRecord ? toIsoDate(usage.manual_updated_at) : null,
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

      const [subscriptionRows] = await db.query(
        `SELECT id, user_id, service_name, normalized_merchant, amount, currency, billing_cycle,
                next_billing_date, last_payment_date, status, source, category, metadata,
                plan_name, provider_subscription_id, gmail_account_email, gmail_connection_id
         FROM subscriptions
         WHERE user_id = ?
           AND status NOT IN ('pending', 'failed', 'unpaid', 'refunded')
           ${process.env.NODE_ENV === "production" ? "AND source <> 'BANK_SANDBOX'" : ""}
         ORDER BY service_name ASC, id ASC`,
        [userId]
      );
      const subscriptions = deduplicateLegacyGmailRows(subscriptionRows);

      const [usageRows] = await db.query(
        `SELECT t.subscription_id, t.source, t.created_at AS tracking_started_at, t.enabled_since, t.last_seen_at,
                t.manual_usage_days, t.manual_last_used_date, t.manual_updated_at,
                MAX(e.activity_date) AS last_activity_date,
                MAX(e.created_at) AS last_activity_at,
                COUNT(DISTINCT CASE WHEN e.activity_date BETWEEN ? AND ? THEN e.activity_date END) AS active_days,
                COUNT(DISTINCT CASE WHEN e.created_at >= UTC_TIMESTAMP() - INTERVAL 30 DAY THEN e.activity_date END) AS active_days_30,
                COUNT(DISTINCT e.activity_date) AS total_usage_days,
                COALESCE(SUM(CASE WHEN e.activity_date BETWEEN ? AND ? THEN e.active_minutes ELSE 0 END), 0) AS active_minutes,
                COALESCE(SUM(CASE WHEN e.created_at >= UTC_TIMESTAMP() - INTERVAL 30 DAY THEN e.active_minutes ELSE 0 END), 0) AS active_minutes_30,
                COALESCE(c.coverage_days, 0) AS coverage_days
         FROM subscription_usage_tracking t
         LEFT JOIN subscription_usage_events e
           ON e.tracking_id = t.id AND e.user_id = t.user_id
         LEFT JOIN (
           SELECT tracking_id, user_id,
                  COUNT(DISTINCT CASE WHEN coverage_date BETWEEN UTC_DATE() - INTERVAL 29 DAY AND UTC_DATE() THEN coverage_date END) AS coverage_days
           FROM subscription_usage_coverage GROUP BY tracking_id, user_id
         ) c ON c.tracking_id = t.id AND c.user_id = t.user_id
         WHERE t.user_id = ? AND t.enabled = 1 AND t.source IN ('browser_extension', 'manual')
         GROUP BY t.subscription_id, t.source, t.created_at, t.enabled_since, t.last_seen_at, t.manual_usage_days, t.manual_last_used_date, t.manual_updated_at, c.coverage_days`,
        [start, today, start, today, userId]
      );

      const usageBySubscription = new Map();
      usageRows.forEach((row) => {
        const mapped = { ...row, tracking_enabled: true, usage_timestamp: row.source === "manual" ? row.manual_updated_at : row.last_seen_at };
        const existing = usageBySubscription.get(Number(row.subscription_id));
        const preferAutomatic = mapped.source === "browser_extension" && existing?.source !== "browser_extension";
        const preferRow = !existing || preferAutomatic || (mapped.source === existing.source && new Date(mapped.usage_timestamp || 0) > new Date(existing.usage_timestamp || 0));
        if (preferRow) usageBySubscription.set(Number(row.subscription_id), mapped);
      });
      const rows = subscriptions.map((row) => {
        const usageCandidates = [row.id, ...(row.duplicate_ids || [])]
          .map((id) => usageBySubscription.get(Number(id)))
          .filter(Boolean)
          .sort((a, b) => Number(b.active_days || 0) - Number(a.active_days || 0) ||
            String(b.last_activity_date || "").localeCompare(String(a.last_activity_date || "")));
        return mapSubscription(row, usageCandidates[0], { period, today });
      });

      return {
        period,
        period_start: fixedDays ? start : null,
        period_end: today,
        subscriptions: rows,
      };
    },
  };
}

module.exports = {
  VALID_PERIODS,
  normalizePeriod,
  classifyUsage,
  monthlyCost,
  mapSubscription,
  deduplicateLegacyGmailRows,
  createUsageAnalyticsService,
};
