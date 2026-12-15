export const UPI_SOURCE_PROVIDERS = Object.freeze({
  upi_google_pay: { id: "google_pay", name: "Google Pay" },
  upi_phonepe: { id: "phonepe", name: "PhonePe" },
  upi_paytm: { id: "paytm", name: "Paytm" },
});

export function selectUpiProviders(selectedSources = [], providers = []) {
  const selected = new Set(Array.isArray(selectedSources) ? selectedSources : []);
  return providers.filter((provider) => selected.has(provider.sourceId));
}

export function getUpiAuthorizationState(connection, error = null) {
  if (error) return "status_unavailable";
  const status = String(connection?.status || "").toUpperCase();
  const authorizationStatus = String(connection?.authorizationStatus || "").toUpperCase();
  if (status === "REVOKED" || authorizationStatus === "REVOKED") return "revoked";
  if (status === "CONNECTED" && connection?.connected === true) return "connected";
  if (status === "PENDING_PARTNER_ACCESS" || authorizationStatus === "PENDING_PARTNER_ACCESS") {
    return "authorization_pending";
  }
  return "not_connected";
}

export function isUpiSyncUnavailable(provider) {
  const capabilities = provider?.capabilities;
  if (!capabilities) return null;
  return capabilities.historicalTransactions !== true || capabilities.incrementalSync !== true;
}

export async function parseUpiApiResponse(response) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok && response.status !== 202) {
    const error = new Error(data.message || data.error || "UPI request failed.");
    error.status = response.status;
    error.code = data.code || null;
    throw error;
  }
  return data;
}
