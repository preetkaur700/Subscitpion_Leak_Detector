const assert = require("node:assert/strict");
const test = require("node:test");
const { classifyUsage, monthlyCost, normalizePeriod, createUsageAnalyticsService } = require("./src/services/usageAnalytics");

test("usage statuses distinguish unavailable, no activity, and frequency levels", () => {
  assert.equal(classifyUsage({ trackingEnabled: false, activeDays: 0, periodDays: 30 }), "Usage Data Unavailable");
  assert.equal(classifyUsage({ trackingEnabled: true, activeDays: 0, periodDays: 30 }), "No Activity Recorded");
  assert.equal(classifyUsage({ trackingEnabled: true, activeDays: 20, periodDays: 30 }), "Frequently Used");
  assert.equal(classifyUsage({ trackingEnabled: true, activeDays: 9, periodDays: 30 }), "Occasionally Used");
  assert.equal(classifyUsage({ trackingEnabled: true, activeDays: 2, periodDays: 30 }), "Rarely Used");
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
      return [[{ subscription_id: 1, source: "manual", tracking_started_at: new Date("2026-01-01T00:00:00Z"), last_activity_date: new Date("2026-02-01T00:00:00Z"), active_days: 2 }]];
    },
  };
  const result = await createUsageAnalyticsService(fakeDb).getAnalytics(22, "30", new Date("2026-02-10T00:00:00Z"));
  assert.equal(result.subscriptions.length, 3);
  assert.equal(result.subscriptions[0].monthly_cost, 100);
  assert.equal(result.subscriptions[0].usage_status, "Rarely Used");
  assert.equal(result.subscriptions[0].cost_per_active_day, 49.28);
  assert.equal(result.subscriptions[1].usage_status, "Usage Data Unavailable");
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

test("manual writes reject subscriptions owned by another account", async () => {
  const queries = [];
  const fakeDb = { async query(sql, params) { queries.push({ sql, params }); return [[]]; } };
  const service = createUsageAnalyticsService(fakeDb);
  assert.equal(await service.enableManualTracking(9, 88), null);
  assert.equal(await service.recordActivity(9, 88, { activity_date: "2026-01-01" }), null);
  assert.equal(queries.length, 2);
  assert.ok(queries.every(({ sql, params }) => /user_id\s*=\s*\?/.test(sql) && params.includes(9)));
});
