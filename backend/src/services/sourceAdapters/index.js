const GmailSourceAdapter = require("./GmailSourceAdapter");
const ManualSourceAdapter = require("./ManualSourceAdapter");
const SmsSourceAdapter = require("./SmsSourceAdapter");
const ReceiptSourceAdapter = require("./ReceiptSourceAdapter");
const GooglePlaySourceAdapter = require("./GooglePlaySourceAdapter");
const AppleSourceAdapter = require("./AppleSourceAdapter");
const BankSourceAdapter = require("./BankSourceAdapter");

const adapters = {
  gmail: new GmailSourceAdapter(),
  manual: new ManualSourceAdapter(),
  sms: new SmsSourceAdapter(),
  receipt: new ReceiptSourceAdapter(),
  google_play: new GooglePlaySourceAdapter(),
  apple_app_store: new AppleSourceAdapter(),
  bank: new BankSourceAdapter(),
};

/**
 * Retrieves the adapter for a given source name.
 *
 * @param {string} sourceName - 'gmail', 'manual', 'sms', 'receipt', 'google_play', 'apple_app_store'
 * @returns {BaseSourceAdapter}
 */
function getSourceAdapter(sourceName = "manual") {
  const key = String(sourceName || "").toLowerCase().trim();
  const normalizedKey = key === "apple" ? "apple_app_store" : key;
  const adapter = adapters[normalizedKey];
  if (!adapter) {
    throw new Error(`Unsupported subscription source: "${sourceName}". Supported sources: ${Object.keys(adapters).join(", ")}`);
  }
  return adapter;
}

/**
 * Returns list of all architecturally supported sources and their current availability status.
 */
function getSupportedSources() {
  return Object.entries(adapters).map(([name, adapter]) => ({
    name,
    available: adapter.isAvailable(),
  }));
}

module.exports = {
  getSourceAdapter,
  getSupportedSources,
  GmailSourceAdapter,
  ManualSourceAdapter,
  SmsSourceAdapter,
  ReceiptSourceAdapter,
  GooglePlaySourceAdapter,
  AppleSourceAdapter,
  BankSourceAdapter,
};
