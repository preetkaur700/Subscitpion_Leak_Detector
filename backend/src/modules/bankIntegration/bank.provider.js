const crypto = require("crypto");
const { generateSyntheticSandboxDataset } = require("./sandboxDataset");

function isSandboxEnabled() {
  if (process.env.BANK_SANDBOX_ENABLED === "false") return false;
  if (process.env.NODE_ENV === "production" && process.env.BANK_SANDBOX_ENABLED !== "true") {
    return false;
  }
  return true;
}

function hasLivePartnerCredentials(prefix) {
  return Boolean(
    process.env[`${prefix}_CLIENT_ID`] &&
    process.env[`${prefix}_CLIENT_SECRET`] &&
    process.env[`${prefix}_BASE_URL`]
  );
}

const PROVIDER_CATALOG = [
  {
    id: "aa_sandbox",
    name: "SubSense RBI-AA Sandbox",
    role: "Sandbox AA / FIU Simulator",
    mode: "sandbox",
    regulatoryStatus: "Sandbox simulation only — no live customer bank data is accessed.",
    supportedFips: ["HDFC Bank (Sandbox)", "ICICI Bank (Sandbox)", "SBI (Sandbox)"],
    isAvailable: () => isSandboxEnabled(),
    availabilityReason: () =>
      isSandboxEnabled()
        ? "Sandbox mode active for Milestone 1 integration testing."
        : "Sandbox mode is disabled in this environment.",
  },
  {
    id: "sahamati_fiu_partner",
    name: "Regulated AA FIU / TSP Partner (Sahamati / ReBIT)",
    role: "Regulated FIU Partner Gateway",
    mode: "live",
    regulatoryStatus:
      "Requires RBI/SEBI/IRDAI/PFRDA-regulated FIU partner agreement, Sahamati auditor certification, and server-side API credentials.",
    supportedFips: ["All RBI AA-enabled FIPs (subject to partner onboarding)"],
    isAvailable: () => hasLivePartnerCredentials("AA_PARTNER"),
    availabilityReason: () =>
      hasLivePartnerCredentials("AA_PARTNER")
        ? "Regulated AA partner credentials configured."
        : "Not configured: requires regulated FIU partner onboarding and server-side credentials.",
  },
];

function getProviderMeta(providerId) {
  return PROVIDER_CATALOG.find((p) => p.id === providerId) || null;
}

function listProviders() {
  return PROVIDER_CATALOG.map((p) => {
    const available = p.isAvailable();
    return {
      id: p.id,
      name: p.name,
      role: p.role,
      mode: p.mode,
      available,
      configured: available,
      status: available ? (p.mode === "sandbox" ? "sandbox_ready" : "configured") : "not_configured",
      regulatoryStatus: p.regulatoryStatus,
      availabilityReason: p.availabilityReason(),
      supportedFips: p.supportedFips,
    };
  });
}

function getSandboxAccountsForUser(userId) {
  const uidSuffix = String(Number(userId) || 1).padStart(2, "0");
  return [
    {
      externalAccountId: `aa_sbx_hdfc_${uidSuffix}`,
      maskedAccountNumber: `XXXX${uidSuffix}41`,
      accountType: "Savings",
      bankName: "HDFC Bank",
    },
    {
      externalAccountId: `aa_sbx_icici_${uidSuffix}`,
      maskedAccountNumber: `XXXX${uidSuffix}88`,
      accountType: "Current",
      bankName: "ICICI Bank",
    },
  ];
}

function monthOffsetIso(monthsAgo, dayOfMonth) {
  const now = new Date();
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - monthsAgo, dayOfMonth));
  return d.toISOString().slice(0, 10);
}

function daysAgoIso(daysAgo) {
  const d = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

function getSandboxTransactions(accounts = [], { dataFrom, dataTo } = {}) {
  if (!isSandboxEnabled() || process.env.NODE_ENV === "production") {
    return [];
  }
  const dataset = generateSyntheticSandboxDataset(accounts);

  // In sandbox mode, ensure at least a 13-month lookback window so annual recurring test patterns
  // are visible even on previously created 6-month sandbox consents.
  const endLimit = dataTo || new Date().toISOString().slice(0, 10);
  const minLookbackDate = new Date(`${endLimit}T00:00:00Z`);
  minLookbackDate.setUTCMonth(minLookbackDate.getUTCMonth() - 13);
  const minLookbackIso = minLookbackDate.toISOString().slice(0, 10);
  const effectiveFrom = dataFrom && dataFrom < minLookbackIso ? dataFrom : minLookbackIso;

  return dataset.filter((txn) => {
    if (effectiveFrom && txn.transactionDate < effectiveFrom) return false;
    if (endLimit && txn.transactionDate > endLimit) return false;
    return true;
  });
}

function buildConsentRedirectUrl({ providerId, stateToken, consentReference, redirectOrigin, appBaseUrl }) {
  const provider = getProviderMeta(providerId);
  if (!provider || !provider.isAvailable()) {
    const err = new Error(provider?.availabilityReason() || "Selected bank provider is not configured.");
    err.code = "PROVIDER_NOT_CONFIGURED";
    err.statusCode = 503;
    throw err;
  }

  if (provider.mode === "sandbox") {
    const origin = (
      redirectOrigin ||
      process.env.FRONTEND_URL ||
      appBaseUrl ||
      "http://localhost:5173"
    ).replace(/\/$/, "");
    const params = new URLSearchParams({
      provider: provider.id,
      state: stateToken,
      consentRef: consentReference,
    });
    return {
      authorizationUrl: `${origin}/bank/sandbox-consent?${params.toString()}`,
      mode: "sandbox",
    };
  }

  const err = new Error(
    "Live regulated AA partner adapter requires official partner onboarding and credential verification."
  );
  err.code = "PROVIDER_NOT_CONFIGURED";
  err.statusCode = 503;
  throw err;
}

function fetchProviderAuthorizedAccounts({ providerId, userId }) {
  const provider = getProviderMeta(providerId);
  if (!provider || !provider.isAvailable()) {
    const err = new Error(provider?.availabilityReason() || "Bank provider unavailable.");
    err.code = "PROVIDER_NOT_CONFIGURED";
    err.statusCode = 503;
    throw err;
  }

  if (provider.mode === "sandbox") {
    return getSandboxAccountsForUser(userId);
  }

  const err = new Error("Live AA account retrieval is disabled until partner integration is approved.");
  err.code = "PROVIDER_NOT_CONFIGURED";
  err.statusCode = 503;
  throw err;
}

function fetchProviderTransactions({ providerId, accounts, dataFrom, dataTo }) {
  const provider = getProviderMeta(providerId);
  if (!provider || !provider.isAvailable()) {
    const err = new Error(provider?.availabilityReason() || "Bank provider unavailable.");
    err.code = "PROVIDER_NOT_CONFIGURED";
    err.statusCode = 503;
    throw err;
  }

  if (provider.mode === "sandbox") {
    return getSandboxTransactions(accounts, { dataFrom, dataTo });
  }

  const err = new Error("Live AA transaction fetch is disabled until partner integration is approved.");
  err.code = "PROVIDER_NOT_CONFIGURED";
  err.statusCode = 503;
  throw err;
}

function generateReference(prefix) {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}

module.exports = {
  isSandboxEnabled,
  getProviderMeta,
  listProviders,
  buildConsentRedirectUrl,
  fetchProviderAuthorizedAccounts,
  fetchProviderTransactions,
  generateReference,
};
