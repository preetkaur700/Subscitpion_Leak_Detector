import test from "node:test";
import assert from "node:assert/strict";
import {
  getUpiAuthorizationState,
  isUpiSyncUnavailable,
  parseUpiApiResponse,
  selectUpiProviders,
  UPI_SOURCE_PROVIDERS,
} from "../src/services/upiApiContract.js";

const catalog = Object.values(UPI_SOURCE_PROVIDERS).map((provider) => ({
  ...provider,
  sourceId: Object.keys(UPI_SOURCE_PROVIDERS).find((key) => UPI_SOURCE_PROVIDERS[key] === provider),
  capabilities: { historicalTransactions: false, incrementalSync: false },
}));

test("provider selection returns only selected catalog entries and ignores unknown sources", () => {
  const selected = selectUpiProviders(["upi_phonepe", "upi_unknown"], catalog);
  assert.deepEqual(selected.map((provider) => provider.id), ["phonepe"]);
  assert.deepEqual(selectUpiProviders(["upi_google_pay", "upi_phonepe", "upi_paytm"], catalog).map((provider) => provider.id), ["google_pay", "phonepe", "paytm"]);
  assert.deepEqual(selectUpiProviders("upi_paytm", catalog), []);
});

test("pending, confirmed connected, revoked and unavailable states are distinct", () => {
  assert.equal(getUpiAuthorizationState({ status: "PENDING_PARTNER_ACCESS", connected: false }), "authorization_pending");
  assert.equal(getUpiAuthorizationState({ status: "CONNECTED", connected: true }), "connected");
  assert.equal(getUpiAuthorizationState({ status: "REVOKED", connected: false }), "revoked");
  assert.equal(getUpiAuthorizationState({ status: "CONNECTED", connected: false }), "not_connected");
  assert.equal(getUpiAuthorizationState(null, new Error("offline")), "status_unavailable");
  assert.equal(isUpiSyncUnavailable(catalog[0]), true);
  assert.equal(isUpiSyncUnavailable({ capabilities: { historicalTransactions: true, incrementalSync: true } }), false);
  assert.equal(isUpiSyncUnavailable({}), null);
});

test("API response parser preserves pending responses and surfaces server/auth failures", async () => {
  const pending = await parseUpiApiResponse({
    ok: false,
    status: 202,
    json: async () => ({ status: "PENDING_PARTNER_ACCESS", connected: false }),
  });
  assert.equal(pending.status, "PENDING_PARTNER_ACCESS");

  await assert.rejects(
    parseUpiApiResponse({ ok: false, status: 503, json: async () => ({ message: "Provider status unavailable", code: "UPI_STATUS_UNAVAILABLE" }) }),
    (error) => error.status === 503 && error.code === "UPI_STATUS_UNAVAILABLE" && /unavailable/.test(error.message),
  );
  await assert.rejects(
    parseUpiApiResponse({ ok: false, status: 401, json: async () => ({ error: "Authorization token is required" }) }),
    (error) => error.status === 401 && /token/.test(error.message),
  );
});
