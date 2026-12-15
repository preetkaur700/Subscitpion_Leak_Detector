/**
 * Synthetic RBI Account Aggregator Sandbox Dataset Loader
 *
 * Reads the static fictional test dataset from `backend/data/sandbox/transactions.json`
 * strictly in non-production sandbox mode and associates each transaction with the user's
 * selected sandbox bank accounts (`accounts[0]` and `accounts[1] || accounts[0]`).
 *
 * Ground-truth labels in `transactions.json` MUST ONLY be used for post-detection evaluation —
 * NEVER for creating subscriptions.
 */

const fs = require("fs");
const path = require("path");

const SANDBOX_DATASET_PATH = path.resolve(__dirname, "../../../data/sandbox/transactions.json");

let cachedDataset = null;

function loadSandboxDatasetFile() {
  if (process.env.NODE_ENV === "production" || process.env.BANK_SANDBOX_ENABLED === "false") {
    return { groundTruth: { expectedRecurring: [], expectedNonRecurringMerchants: [] }, transactions: [] };
  }
  if (cachedDataset) return cachedDataset;

  const raw = fs.readFileSync(SANDBOX_DATASET_PATH, "utf8");
  const parsed = JSON.parse(raw);
  cachedDataset = {
    groundTruth: parsed.groundTruth || { expectedRecurring: [], expectedNonRecurringMerchants: [] },
    transactions: Array.isArray(parsed.transactions) ? parsed.transactions : [],
  };
  return cachedDataset;
}

const SANDBOX_GROUND_TRUTH = loadSandboxDatasetFile().groundTruth;

function generateSyntheticSandboxDataset(accounts = []) {
  if (process.env.NODE_ENV === "production" || process.env.BANK_SANDBOX_ENABLED === "false") {
    return [];
  }
  const primary = accounts[0];
  if (!primary) return [];
  const secondary = accounts[1] || primary;

  const primaryExt = primary.external_account_id || primary.externalAccountId;
  const secondaryExt = secondary.external_account_id || secondary.externalAccountId;

  const { transactions } = loadSandboxDatasetFile();
  return transactions.map((row) => {
    const useSecondary = row.accountSlot === "secondary";
    const acct = useSecondary ? secondary : primary;
    const extAcctId = useSecondary ? secondaryExt : primaryExt;
    return {
      accountId: acct.id,
      externalAccountId: extAcctId,
      externalTransactionId: row.transactionId,
      narration: row.description || "",
      merchant: row.merchant,
      amount: Number(row.amount),
      currency: row.currency || "INR",
      transactionDate: row.transactionDate,
      direction: row.direction || "Debit",
      isReversal: Boolean(row.isReversal),
      categoryHint: row.category || "Other",
      source: row.source || "BANK_SANDBOX",
    };
  });
}

module.exports = {
  SANDBOX_DATASET_PATH,
  SANDBOX_GROUND_TRUTH,
  loadSandboxDatasetFile,
  generateSyntheticSandboxDataset,
};
