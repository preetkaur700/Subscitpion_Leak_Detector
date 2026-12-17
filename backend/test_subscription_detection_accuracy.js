const test = require("node:test");
const assert = require("node:assert/strict");

const {
  resolveBillingCycle,
  addBillingCycleUtc,
  calculateRenewalDate,
  evaluateSubscriptionStatus,
  findMatchingSubscriptionRow,
} = require("./src/services/subscriptionPipelineService");
const { classifyHistoricalSubscription } = require("./src/services/historicalRecoveryService");
const { evaluateTransactionMatch, evaluateCrossSourceMatch } = require("./src/utils/crossSourceMatcher");

test("baseline: regular monthly and quarterly synthetic payments infer their cycles", () => {
  const monthly = resolveBillingCycle({ events: [
    { payment_date: "2025-01-15" }, { payment_date: "2025-02-15" }, { payment_date: "2025-03-15" },
  ] });
  const quarterly = resolveBillingCycle({ events: [
    { payment_date: "2025-01-31" }, { payment_date: "2025-04-30" }, { payment_date: "2025-07-31" },
  ] });
  assert.equal(monthly.billing_cycle, "monthly");
  assert.equal(quarterly.billing_cycle, "quarterly");
});

test("baseline: renewal calculations clamp month-end and leap-day dates", () => {
  assert.equal(addBillingCycleUtc("2025-01-31", "monthly"), "2025-02-28");
  assert.equal(addBillingCycleUtc("2024-02-29", "yearly"), "2025-02-28");
});

test("baseline: renewal output distinguishes explicit dates from estimates", () => {
  const estimated = calculateRenewalDate({
    status: "active", lastPaymentDate: "2025-01-31", billingCycle: "monthly", hasRecurringEvidence: true,
  });
  const confirmed = calculateRenewalDate({ status: "active", explicitRenewalDate: "2025-02-28" });
  assert.equal(estimated.renewal_type, "estimated");
  assert.equal(confirmed.renewal_type, "confirmed");
});

test("baseline: missing payments require verification rather than cancellation", () => {
  const result = evaluateSubscriptionStatus([
    { payment_status: "completed", payment_date: "2024-01-01", billing_cycle: "monthly", payment_type: "subscription" },
  ], null, { now: "2025-01-01T00:00:00Z" });
  assert.equal(result.status, "needs_verification");
  assert.equal(result.potentially_forgotten, true);

  const historical = classifyHistoricalSubscription([
    { payment_status: "completed", payment_date: "2024-01-01", billing_cycle: "monthly" },
  ], null, { now: "2025-01-01T00:00:00Z" });
  assert.notEqual(historical.status, "cancelled");
  assert.equal(historical.potentially_forgotten, true);
});

test("baseline: matching rejects unrelated merchants and separate same-source transactions", () => {
  const common = { amount: 12, currency: "USD", payment_status: "completed" };
  const unrelated = evaluateTransactionMatch(
    { ...common, source: "gmail", service_name: "Acme Video", payment_date: "2025-01-10" },
    { ...common, source: "sms", service_name: "Northstar Music", payment_date: "2025-01-10" }
  );
  assert.equal(unrelated.is_match, false);

  const sameSourceDifferentDates = evaluateTransactionMatch(
    { ...common, source: "gmail", service_name: "Acme Video", payment_date: "2025-01-10" },
    { ...common, source: "gmail", service_name: "Acme Video", payment_date: "2025-02-10" }
  );
  assert.equal(sameSourceDifferentDates.is_match, false);
});

test("baseline: distinct subscription tiers are not cross-source matched by merchant alone", () => {
  const match = evaluateCrossSourceMatch(
    { id: 1, source: "gmail", service_name: "Acme", normalized_merchant: "acme", amount: 10, currency: "USD", billing_cycle: "monthly", status: "active" },
    { id: 2, source: "sms", service_name: "Acme", normalized_merchant: "acme", amount: 100, currency: "USD", billing_cycle: "monthly", status: "active" }
  );
  assert.equal(match.is_match, false);
});

test("improved cadence inference tolerates month-end drift and one outlier", () => {
  const result = resolveBillingCycle({ events: [
    { payment_date: "2025-01-31" },
    { payment_date: "2025-02-28" },
    { payment_date: "2025-03-31" },
    { payment_date: "2025-05-07" },
    { payment_date: "2025-06-07" },
  ] });
  assert.equal(result.billing_cycle, "monthly");
});

test("custom cadence requires repeated, consistent intervals", () => {
  const regular = resolveBillingCycle({ events: [
    { payment_date: "2025-01-01" }, { payment_date: "2025-01-15" }, { payment_date: "2025-01-29" },
  ] });
  const irregular = resolveBillingCycle({ events: [
    { payment_date: "2025-01-01" }, { payment_date: "2025-01-15" }, { payment_date: "2025-02-06" },
  ] });
  assert.equal(regular.billing_cycle, "custom");
  assert.equal(regular.custom_interval_days, 14);
  assert.equal(irregular.billing_cycle, "unknown");
});

test("yearly and variable-amount events keep cadence while unrelated intervals stay unknown", () => {
  const yearly = resolveBillingCycle({ events: [
    { payment_date: "2023-01-31" }, { payment_date: "2024-01-31" },
  ] });
  const changingAmounts = resolveBillingCycle({ events: [
    { payment_date: "2025-01-10", amount: 12 },
    { payment_date: "2025-02-10", amount: 15 },
    { payment_date: "2025-03-10", amount: 18 },
  ] });
  const unrelated = resolveBillingCycle({ events: [
    { payment_date: "2025-01-01" }, { payment_date: "2025-01-20" }, { payment_date: "2025-03-12" },
  ] });
  assert.equal(yearly.billing_cycle, "yearly");
  assert.equal(changingAmounts.billing_cycle, "monthly");
  assert.equal(unrelated.billing_cycle, "unknown");
});

test("user-corrected status and renewal date survive live classification", () => {
  const existing = {
    status: "paused",
    status_verified_at: "2025-03-01T00:00:00Z",
    next_billing_date: "2025-04-20",
    renewal_type: "confirmed",
    billing_cycle: "monthly",
    metadata: { user_corrected_fields: ["status", "next_billing_date", "billing_cycle"] },
  };
  const result = evaluateSubscriptionStatus([
    { payment_status: "completed", payment_date: "2025-03-15", billing_cycle: "monthly", payment_type: "subscription" },
  ], existing, { now: "2025-03-16T00:00:00Z" });
  assert.equal(result.status, "paused");
  assert.equal(result.next_billing_date, "2025-04-20");
  assert.equal(result.renewal_type, "confirmed");
});

test("historical classification preserves corrected lifecycle and confirmed renewal", () => {
  const result = classifyHistoricalSubscription([
    { payment_status: "completed", payment_date: "2025-03-15", billing_cycle: "monthly", payment_type: "subscription" },
  ], {
    status: "cancelled",
    status_verified_at: "2025-03-01T00:00:00Z",
    next_billing_date: "2025-04-20",
    renewal_type: "confirmed",
    metadata: { user_corrected_fields: ["status", "next_billing_date"] },
  }, { now: "2025-03-16T00:00:00Z" });
  assert.equal(result.status, "cancelled");
  assert.equal(result.next_billing_date, "2025-04-20");
  assert.equal(result.renewal_type, "confirmed");
});

test("new payment evidence recalculates an estimated historical renewal date", () => {
  const result = classifyHistoricalSubscription([
    { payment_status: "completed", payment_date: "2025-02-15", billing_cycle: "monthly", payment_type: "subscription" },
    { payment_status: "completed", payment_date: "2025-03-15", billing_cycle: "monthly", payment_type: "subscription" },
  ], { status: "active", billing_cycle: "monthly", renewal_type: "estimated", next_billing_date: "2025-03-15" }, { now: "2025-03-16T00:00:00Z" });
  assert.equal(result.next_billing_date, "2025-04-15");
  assert.equal(result.renewal_type, "estimated");
});

test("same merchant with distinct plan or provider identity remains separate", () => {
  const existing = [{
    provider_subscription_id: "prov-basic",
    plan_name: "Basic",
    amount: 10,
    currency: "USD",
    billing_cycle: "monthly",
    metadata: { product_name: "Storage" },
  }];
  assert.equal(findMatchingSubscriptionRow({ provider_subscription_id: "prov-pro", plan_name: "Pro", amount: 10, currency: "USD", billing_cycle: "monthly" }, existing), null);
  assert.equal(findMatchingSubscriptionRow({ plan_name: "Basic", product_name: "Music", amount: 10, currency: "USD", billing_cycle: "monthly" }, existing), null);
});

test("cross-source subscription matcher rejects plan mismatch and unstable amounts", () => {
  const base = { user_id: 7, source: "gmail", normalized_merchant: "acme", amount: 10, currency: "USD", billing_cycle: "monthly", plan_name: "Basic" };
  const differentPlan = evaluateCrossSourceMatch(base, { ...base, source: "sms", plan_name: "Pro" });
  const differentPrice = evaluateCrossSourceMatch({ ...base, plan_name: null }, { ...base, source: "sms", plan_name: null, amount: 30 });
  assert.equal(differentPlan.is_match, false);
  assert.equal(differentPrice.is_match, false);
});

test("Gmail, bank statement, and SMS evidence can link to the same subscription safely", () => {
  const subscription = {
    user_id: 12,
    source: "gmail",
    normalized_merchant: "streambox",
    plan_name: "Standard",
    amount: 15,
    currency: "USD",
    billing_cycle: "monthly",
  };
  for (const source of ["BANK_STATEMENT", "sms"]) {
    const result = evaluateCrossSourceMatch(subscription, {
      ...subscription,
      source,
      plan_name: "Standard",
    });
    assert.equal(result.is_match, true, `${source} should match the same plan`);
  }

  const payment = { service_name: "Streambox", normalized_merchant: "streambox", amount: 15, currency: "USD", payment_date: "2025-03-15", payment_status: "completed" };
  for (const source of ["BANK_STATEMENT", "sms"]) {
    const duplicate = evaluateTransactionMatch({ ...payment, source: "gmail" }, { ...payment, source });
    assert.equal(duplicate.is_match, true, `${source} transaction should deduplicate against Gmail`);
  }
});

test("active, trial, paused, expired, cancelled, and failed lifecycle evidence is distinguished", () => {
  const now = "2025-03-16T00:00:00Z";
  const evaluate = (payment_status, date = "2025-03-15") => evaluateSubscriptionStatus([
    { payment_status, payment_date: date, billing_cycle: "monthly", payment_type: "subscription" },
  ], null, { now });
  assert.equal(evaluate("completed").status, "active");
  assert.equal(evaluate("trial").status, "trial");
  assert.equal(evaluate("paused").status, "paused");
  assert.equal(evaluate("expired").status, "expired");
  assert.equal(evaluate("cancelled").status, "cancelled");
  const failed = evaluateSubscriptionStatus([
    { payment_status: "completed", payment_date: "2025-02-15", billing_cycle: "monthly", payment_type: "subscription" },
    { payment_status: "failed", payment_date: "2025-03-15", billing_cycle: "monthly" },
  ], null, { now });
  assert.equal(failed.status, "needs_verification");
  assert.match(failed.status_evidence.join(" "), /failure/i);
});
