const assert = require("node:assert/strict");
const test = require("node:test");
const { classifyUsage, mapSubscription, monthlyCost, normalizePeriod, deduplicateLegacyGmailRows, createUsageAnalyticsService } = require("./src/services/usageAnalytics");

test("automatic usage classification is minute-based immediately and conservative for zero use", () => {
  assert.equal(classifyUsage({ trackingEnabled: false, activeMinutes: 0 }), "Unknown");
  assert.equal(classifyUsage({ trackingEnabled: true, activeMinutes: 0, coverageDays: 0 }), "Collecting Usage Data");
  assert.equal(classifyUsage({ trackingEnabled: true, activeMinutes: 0, coverageDays: 1, noUsage24Hours: true }), "No Usage Detected in the Last 24 Hours");
  assert.equal(classifyUsage({ trackingEnabled: true, activeMinutes: 1, coverageDays: 1 }), "Rarely Used");
  assert.equal(classifyUsage({ trackingEnabled: true, activeMinutes: 59, coverageDays: 1 }), "Rarely Used");
  assert.equal(classifyUsage({ trackingEnabled: true, activeMinutes: 60, coverageDays: 1 }), "Moderately Used");
  assert.equal(classifyUsage({ trackingEnabled: true, activeMinutes: 299, coverageDays: 1 }), "Moderately Used");
  assert.equal(classifyUsage({ trackingEnabled: true, activeMinutes: 300, coverageDays: 1 }), "Frequently Used");
  assert.equal(classifyUsage({ trackingEnabled: true, activeMinutes: 0, coverageDays: 29, noUsage24Hours: true }), "No Usage Detected in the Last 24 Hours");
  assert.equal(classifyUsage({ trackingEnabled: true, activeMinutes: 0, coverageDays: 30 }), "Potentially Unused");
});

test("manual usage is treated as user-confirmed 30-day data and exposes its method", () => {
  const mapped = mapSubscription({ id: 4, service_name: "Video plan", amount: 399, currency: "INR", billing_cycle: "monthly", status: "active" }, {
    source: "manual", tracking_enabled: true, manual_usage_days: 0,
    manual_last_used_date: null, manual_updated_at: new Date("2026-11-10T00:00:00Z"),
    active_days: 0, active_days_30: 0, coverage_days: 0,
  }, { period: "30", today: "2026-12-17" });
  assert.equal(mapped.usage_status, "Manually Reported");
  assert.equal(mapped.manual_usage, true);
  assert.equal(mapped.usage_data_source, "Manually confirmed");
  assert.equal(mapped.active_days, 0);
  assert.equal(mapped.tracking_coverage_days, 0, "manual entries do not count as observed tracker coverage");
});

test("automatic event data takes precedence over a newer manual note for classification", async () => {
  const db = {
    async query(sql) {
      if (sql.includes("FROM subscriptions")) return [[{ id: 8, user_id: 2, service_name: "Spotify", amount: 10, currency: "USD", billing_cycle: "monthly", status: "active" }]];
      return [[
        { subscription_id: 8, source: "manual", manual_usage_days: 0, manual_updated_at: new Date("2026-02-10T00:00:00Z") },
        { subscription_id: 8, source: "browser_extension", tracking_started_at: new Date("2026-02-01T00:00:00Z"), enabled_since: new Date("2026-02-01T00:00:00Z"), last_seen_at: new Date("2026-02-09T00:00:00Z"), active_minutes_30: 320, active_days_30: 3, active_days: 3, coverage_days: 3 },
      ]];
    },
  };
  const result = await createUsageAnalyticsService(db).getAnalytics(2, "30", new Date("2026-02-10T00:00:00Z"));
  assert.equal(result.subscriptions[0].usage_status, "Frequently Used");
  assert.equal(result.subscriptions[0].active_minutes_30, 320);
  assert.equal(result.subscriptions[0].manual_usage, false);
});

test("periods and billing cycle costs normalize monthly and yearly spend", () => {
  assert.equal(normalizePeriod("12"), "12");
  assert.equal(normalizePeriod("unexpected"), "30");
  assert.equal(monthlyCost(1200, "yearly"), 100);
  assert.equal(monthlyCost(300, "quarterly"), 100);
  assert.equal(monthlyCost(100, "monthly"), 100);
  assert.equal(monthlyCost(200, "biweekly"), 200 * 26 / 12);
  assert.equal(monthlyCost(100, "unknown"), null);
});

test("analytics deduplicates only legacy Gmail copies of the same account plan", () => {
  const rows = [
    { id: 1, user_id: 22, service_name: "ChatGPT Go", normalized_merchant: "chatgpt", amount: 399, currency: "INR", billing_cycle: "monthly", status: "active", source: "gmail", gmail_connection_id: 4, gmail_account_email: "owner@example.com", metadata: "{}" },
    { id: 2, user_id: 22, service_name: "ChatGPT Go", normalized_merchant: "chatgpt", amount: 399, currency: "INR", billing_cycle: "monthly", status: "active", source: "gmail", gmail_connection_id: 4, gmail_account_email: "owner@example.com", metadata: "{}" },
    { id: 3, user_id: 22, service_name: "ChatGPT Go", normalized_merchant: "chatgpt", amount: 399, currency: "INR", billing_cycle: "monthly", status: "active", source: "gmail", gmail_connection_id: 5, gmail_account_email: "other@example.com", metadata: "{}" },
    { id: 4, user_id: 22, service_name: "ChatGPT Go", normalized_merchant: "chatgpt", amount: 399, currency: "INR", billing_cycle: "monthly", status: "active", source: "manual", metadata: "{}" },
  ];

  const result = deduplicateLegacyGmailRows(rows);
  assert.equal(result.length, 3);
  assert.deepEqual(result.find((row) => row.id === 1).duplicate_ids, [2]);
  assert.ok(result.some((row) => row.id === 3), "a separate Gmail account remains a separate plan record");
  assert.ok(result.some((row) => row.id === 4), "a manual subscription remains a separate plan record");
});

test("analytics totals one legacy Gmail copy once and retains payment ID aliases", async () => {
  const fakeDb = {
    async query(sql) {
      if (sql.includes("FROM subscriptions")) return [[
        { id: 1, user_id: 22, service_name: "ChatGPT Go", normalized_merchant: "chatgpt", amount: 399, currency: "INR", billing_cycle: "monthly", status: "active", source: "gmail", gmail_connection_id: 4, metadata: "{}" },
        { id: 2, user_id: 22, service_name: "ChatGPT Go", normalized_merchant: "chatgpt", amount: 399, currency: "INR", billing_cycle: "monthly", status: "active", source: "gmail", gmail_connection_id: 4, metadata: "{}" },
      ]];
      return [[{ subscription_id: 2, source: "browser_extension", tracking_started_at: new Date("2026-01-01T00:00:00Z"), last_activity_date: "2026-02-09", active_days: 2, active_days_30: 2, active_minutes_30: 12, coverage_days: 30 }]];
    },
  };

  const result = await createUsageAnalyticsService(fakeDb).getAnalytics(22, "30", new Date("2026-02-10T00:00:00Z"));
  assert.equal(result.subscriptions.length, 1);
  assert.equal(result.subscriptions[0].monthly_cost, 399);
  assert.deepEqual(result.subscriptions[0].duplicate_ids, [2]);
  assert.equal(result.subscriptions[0].usage_status, "Rarely Used", "usage history from a duplicate row remains attached to the surviving plan");
});

test("analytics is tenant scoped and includes sparse, missing-renewal, and inactive subscriptions", async () => {
  const calls = [];
  const fakeDb = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes("FROM subscriptions")) return [[
        { id: 1, user_id: 22, service_name: "Annual plan", amount: 1200, currency: "INR", billing_cycle: "yearly", status: "active", metadata: "{}" },
        { id: 2, user_id: 22, service_name: "Expired plan", amount: 300, currency: "INR", billing_cycle: "quarterly", status: "expired", next_billing_date: null, metadata: "{}" },
        { id: 3, user_id: 22, service_name: "Cancelled plan", amount: 100, currency: "INR", billing_cycle: "monthly", status: "cancelled", metadata: "{}" },
      ]];
      return [[{ subscription_id: 1, source: "browser_extension", tracking_started_at: new Date("2026-01-01T00:00:00Z"), last_activity_date: new Date("2026-02-01T00:00:00Z"), active_days: 2, active_days_30: 2, active_minutes_30: 60, coverage_days: 30 }]];
    },
  };
  const result = await createUsageAnalyticsService(fakeDb).getAnalytics(22, "30", new Date("2026-02-10T00:00:00Z"));
  assert.equal(result.subscriptions.length, 3);
  assert.equal(result.subscriptions[0].monthly_cost, 100);
  assert.equal(result.subscriptions[0].usage_status, "Moderately Used");
  assert.equal(result.subscriptions[0].active_minutes_30, 60);
  assert.equal(result.subscriptions[0].cost_per_active_day, 49.28);
  assert.equal(result.subscriptions[1].usage_status, "Unknown");
  assert.equal(result.subscriptions[1].next_renewal_date, null);
  assert.equal(result.subscriptions[2].status, "cancelled");
  assert.equal(result.subscriptions[0].yearly_cost, 1200);
  assert.ok(calls.every(({ params }) => params.includes(22)), "every data query must include authenticated user ID");
  assert.ok(calls.every(({ sql }) => /user_id\s*=\s*\?/.test(sql)), "every query must scope user-owned rows");
});

test("analytics handles one subscription and large portfolios without a hard-coded row limit", async () => {
  let subscriptions = [{ id: 1, user_id: 5, service_name: "One", amount: 10, currency: "INR", billing_cycle: "monthly", status: "active" }];
  const db = { async query(sql) { return sql.includes("FROM subscriptions") ? [subscriptions] : [[]]; } };
  const service = createUsageAnalyticsService(db);
  assert.equal((await service.getAnalytics(5, "7", new Date("2026-03-01T00:00:00Z"))).subscriptions.length, 1);
  subscriptions = Array.from({ length: 150 }, (_, index) => ({
    id: index + 1, user_id: 5, service_name: `Service ${index + 1}`, amount: 10,
    currency: "INR", billing_cycle: "monthly", status: "active",
  }));
  assert.equal((await service.getAnalytics(5, "all", new Date("2026-03-01T00:00:00Z"))).subscriptions.length, 150);
});

test("manual usage recording methods are not exposed", () => {
  const service = createUsageAnalyticsService({ async query() { return [[]]; } });
  assert.equal(service.enableManualTracking, undefined);
  assert.equal(service.recordActivity, undefined);
});
