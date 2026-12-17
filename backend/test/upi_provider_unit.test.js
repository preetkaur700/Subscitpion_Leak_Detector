const test = require("node:test");
const assert = require("node:assert/strict");
const providerService = require("../src/modules/upi/upiProviderService");
const { evaluateTransactionMatch } = require("../src/utils/crossSourceMatcher");

test("catalog exposes three providers without claiming authorization or sync", () => {
  const providers = providerService.listProviders();
  assert.deepEqual(providers.map((provider) => provider.id), ["google_pay", "phonepe", "paytm"]);
  for (const provider of providers) {
    assert.equal(provider.authorizationStatus, "PENDING_PARTNER_ACCESS");
    assert.equal(provider.connected, false);
    assert.equal(provider.capabilities.authorization, false);
    assert.equal(provider.capabilities.historicalTransactions, false);
    assert.equal(provider.capabilities.incrementalSync, false);
  }
});

test("connect, history, incremental sync and revoke remain pending per user", () => {
  for (const operation of ["connect", "historical_sync", "incremental_sync", "revoke"]) {
    const first = providerService.pendingResult("google_pay", 101, operation);
    const second = providerService.pendingResult("google_pay", 202, operation);
    assert.equal(first.status, "PENDING_PARTNER_ACCESS");
    assert.equal(first.connected, false);
    assert.deepEqual(first.transactions, []);
    assert.notEqual(first.userId, second.userId);
  }
  assert.equal(providerService.pendingResult("bogus", 101, "connect").code, "UNKNOWN_UPI_PROVIDER");
  assert.equal(providerService.pendingResult("paytm", null, "connect").code, "USER_REQUIRED");
});

test("local authorized-data adapter reuses bank normalizer and keeps provider provenance", () => {
  const normalized = providerService.normalizeAuthorizedTransaction({
    txnId: "upi-txn-1001",
    transactionDate: "2026-10-14",
    amount: "199.00",
    currency: "INR",
    mode: "UPI",
    type: "DEBIT",
    status: "SUCCESS",
    merchant: "Acme Streaming",
    reference: "123456789012",
  }, { userId: 55, accountId: 8, providerId: "google_pay" });
  assert.equal(normalized.userId, 55);
  assert.equal(normalized.accountId, 8);
  assert.equal(normalized.paymentRail, "UPI");
  assert.equal(normalized.direction, "Debit");
  assert.equal(normalized.paymentStatus, "completed");
  assert.equal(normalized.source, "UPI_GOOGLE_PAY");
  assert.equal(normalized.externalTransactionId, "upi-txn-1001");
  assert.equal(providerService.normalizeAuthorizedTransaction({}, { userId: 55 }), null);
});

test("cross-source duplicate matching honors exact transaction reference and rejects different users", () => {
  const gmail = {
    user_id: 7, source: "GMAIL", payment_status: "completed", transaction_direction: "DEBIT",
    service_name: "Acme Streaming", normalized_merchant: "acme streaming", amount: 199, currency: "INR",
    payment_date: "2026-10-14", upi_reference: "123456789012",
  };
  const upi = { ...gmail, source: "UPI_GOOGLE_PAY" };
  assert.equal(evaluateTransactionMatch(gmail, upi).is_match, true);
  assert.equal(evaluateTransactionMatch(gmail, { ...upi, upi_reference: "999999999999" }).is_match, false);
  assert.equal(evaluateTransactionMatch(gmail, { ...upi, user_id: 8 }).is_match, false);
});
