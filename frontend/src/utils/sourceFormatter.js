/**
 * Normalizes a machine-readable source string into a user-friendly display label.
 * PURELY for UI presentation — NEVER modifies or invents data.
 *
 * @param {string} source - e.g. "gmail", "manual", "google_play", "financial_aggregator"
 * @returns {string} Formatted label (e.g. "Gmail", "Google Play", "Financial Aggregator")
 */
export function formatSourceLabel(source) {
  if (!source || typeof source !== "string") {
    return "Source unavailable";
  }

  const normalized = source.trim().toLowerCase();

  // Known standard aliases for platform conventions
  if (normalized === "gmail") return "Gmail";
  if (normalized === "manual") return "Manual";
  if (normalized === "bank_sandbox") return "BANK_SANDBOX";
  if (normalized === "google_play" || normalized === "googleplay") return "Google Play";
  if (normalized === "apple" || normalized === "apple_app_store" || normalized === "app_store") {
    return "Apple App Store";
  }
  if (normalized === "upi") return "UPI";

  // Dynamic formatter for ANY future unknown source:
  // e.g. "financial_aggregator" -> "Financial Aggregator", "bank_account" -> "Bank Account"
  return normalized
    .replace(/[_-]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .map((word) => {
      if (word === "api" || word === "sdk" || word === "ach") return word.toUpperCase();
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}




