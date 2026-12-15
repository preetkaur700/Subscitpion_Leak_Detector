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

module.exports = {
  isSandboxEnabled,
  getProviderMeta,
  listProviders,
};
