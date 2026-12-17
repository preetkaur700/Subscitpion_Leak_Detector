const { mapRebitDepositTransaction } = require("../bankIntegration/bank.normalizer");

const PROVIDERS = Object.freeze([
  { id: "google_pay", sourceId: "upi_google_pay", name: "Google Pay", authorizationStatus: "PENDING_PARTNER_ACCESS" },
  { id: "phonepe", sourceId: "upi_phonepe", name: "PhonePe", authorizationStatus: "PENDING_PARTNER_ACCESS" },
  { id: "paytm", sourceId: "upi_paytm", name: "Paytm", authorizationStatus: "PENDING_PARTNER_ACCESS" },
]);

function getProvider(providerId) {
  return PROVIDERS.find((provider) => provider.id === providerId) || null;
}

function providerCapabilities(providerId) {
  const provider = getProvider(providerId);
  if (!provider) return null;
  return {
    ...provider,
    capabilities: {
      providerDiscovery: true,
      connectionInitiation: false,
      authorization: false,
      historicalTransactions: false,
      incrementalSync: false,
      revocation: false,
      localNormalization: true,
    },
    status: "PENDING_PARTNER_ACCESS",
    connected: false,
    message: "Authorized provider access is not configured. Selecting this source records a preference only.",
  };
}

function listProviders() {
  return PROVIDERS.map(({ id }) => providerCapabilities(id));
}

function pendingResult(providerId, userId, operation) {
  if (!userId) return { status: "UNAUTHENTICATED", code: "USER_REQUIRED" };
  const provider = providerCapabilities(providerId);
  if (!provider) return { status: "UNSUPPORTED_PROVIDER", code: "UNKNOWN_UPI_PROVIDER" };
  return {
    status: "PENDING_PARTNER_ACCESS",
    code: "PENDING_PARTNER_ACCESS",
    operation,
    providerId,
    userId: String(userId),
    connected: false,
    authorizationStatus: provider.authorizationStatus,
    syncAvailable: false,
    transactions: [],
    message: provider.message,
  };
}

function normalizeAuthorizedTransaction(rawTransaction, context) {
  if (!context?.userId || !context?.accountId) return null;
  return mapRebitDepositTransaction(rawTransaction, {
    userId: context.userId,
    accountId: context.accountId,
    environment: "live",
    sourceOverride: `UPI_${String(context.providerId || "provider").toUpperCase()}`,
  });
}

module.exports = { PROVIDERS, getProvider, providerCapabilities, listProviders, pendingResult, normalizeAuthorizedTransaction };
