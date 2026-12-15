const { pool: db } = require("../../config/db");
const { listProviders } = require("./bank.provider");
const {
  initiateConsentConnection,
  finalizeConsentCallback,
  expireStaleConsentsForUser,
  revokeBankConnection,
} = require("./bank.consent.service");
const { syncBankConnection, detectBankRecurringSummary } = require("./bank.sync.service");

async function getProvidersOverview() {
  return {
    providers: listProviders(),
    eligibilityNote:
      "RBI Account Aggregator (AA) live bank connectivity requires an eligible regulated FIU/TSP partner agreement and cannot bypass licensing requirements.",
  };
}

async function listUserConnections(userId) {
  await expireStaleConsentsForUser(userId);
  const [connections] = await db.query(
    `SELECT id, provider, mode, external_reference, status, last_synced_at, last_error, revoked_at, created_at
     FROM bank_connections
     WHERE user_id = ? AND provider <> 'bank_statement'
     ORDER BY created_at DESC, id DESC`,
    [userId]
  );
  return connections;
}

async function listUserAccounts(userId) {
  await expireStaleConsentsForUser(userId);
  const [accounts] = await db.query(
    `SELECT ba.id, ba.connection_id, ba.external_account_id, ba.masked_account_number,
            ba.account_type, ba.bank_name, ba.is_selected, ba.status, ba.created_at,
            bc.provider, bc.mode, bc.status AS connection_status, bc.last_synced_at
     FROM bank_accounts ba
     JOIN bank_connections bc ON bc.id = ba.connection_id
     WHERE ba.user_id = ? AND bc.provider <> 'bank_statement'
     ORDER BY ba.created_at DESC, ba.id ASC`,
    [userId]
  );
  return accounts.map((a) => ({
    ...a,
    is_selected: Boolean(a.is_selected),
  }));
}

async function updateAccountSelection(userId, accountId, isSelected) {
  const [rows] = await db.query(
    `SELECT id, connection_id, status FROM bank_accounts WHERE id = ? AND user_id = ? LIMIT 1`,
    [accountId, userId]
  );
  if (!rows.length) {
    const err = new Error("Bank account not found.");
    err.statusCode = 404;
    throw err;
  }

  await db.query(
    `UPDATE bank_accounts SET is_selected = ? WHERE id = ? AND user_id = ?`,
    [isSelected ? 1 : 0, accountId, userId]
  );

  return {
    accountId: Number(accountId),
    is_selected: Boolean(isSelected),
  };
}

async function listUserConsents(userId) {
  await expireStaleConsentsForUser(userId);
  const [consents] = await db.query(
    `SELECT bco.id, bco.connection_id, bco.consent_reference, bco.purpose,
            bco.data_from, bco.data_to, bco.fetch_frequency, bco.status,
            bco.expires_at, bco.revoked_at, bco.created_at,
            bc.provider, bc.mode, bc.status AS connection_status
     FROM bank_consents bco
     JOIN bank_connections bc ON bc.id = bco.connection_id
     WHERE bco.user_id = ?
     ORDER BY bco.created_at DESC, bco.id DESC`,
    [userId]
  );
  return consents;
}

async function listUserBankTransactions(userId) {
  return detectBankRecurringSummary(userId);
}

module.exports = {
  getProvidersOverview,
  initiateConsentConnection,
  finalizeConsentCallback,
  listUserConnections,
  listUserAccounts,
  updateAccountSelection,
  listUserConsents,
  syncBankConnection,
  listUserBankTransactions,
  revokeBankConnection,
};
