const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const { pool: db } = require("../../config/db");
const { encrypt } = require("../../utils/encryption");
const {
  getProviderMeta,
  buildConsentRedirectUrl,
  fetchProviderAuthorizedAccounts,
  generateReference,
} = require("./bank.provider");

const STATE_TTL_SECONDS = 15 * 60;
const consumedBankNonces = new Map();

setInterval(() => {
  const now = Date.now();
  for (const [nonce, exp] of consumedBankNonces.entries()) {
    if (now > exp) consumedBankNonces.delete(nonce);
  }
}, 5 * 60 * 1000).unref();

function getStateSecret() {
  return process.env.BANK_STATE_SECRET || process.env.JWT_SECRET;
}

function safeEncryptReference(rawValue) {
  if (!rawValue) return null;
  if (!process.env.ENCRYPTION_KEY) return null;
  try {
    return encrypt(String(rawValue));
  } catch {
    return null;
  }
}

function buildConsentDisclosure(params) {
  return {
    whyRequired:
      "Detects recurring subscriptions, auto-debits, and merchant renewals directly from bank statements even when confirmation emails are unavailable.",
    accessedInformation: [
      "Masked bank account identifiers and account types (Savings / Current)",
      "Transaction date, amount, currency, direction (Debit/Credit), and merchant narration",
      "Authorized consent validity dates and status",
    ],
    neverCollected: [
      "Internet banking usernames or passwords",
      "ATM PINs, UPI PINs, CVVs, or OTPs",
    ],
    purpose: params.purpose,
    dataPeriod: {
      from: params.dataFrom,
      to: params.dataTo,
    },
    fetchFrequency: params.fetchFrequency,
    consentValidityDays: params.consentValidityDays,
  };
}

function issueSignedConsentState({ userId, connectionId, consentReference, provider }) {
  const secret = getStateSecret();
  if (!secret) {
    throw new Error("JWT_SECRET must be set to sign bank authorization state.");
  }

  const nonce = crypto.randomBytes(16).toString("hex");
  return jwt.sign(
    {
      type: "bank_aa_consent_state",
      userId: Number(userId),
      connectionId: Number(connectionId),
      consentReference,
      provider,
      nonce,
    },
    secret,
    { expiresIn: STATE_TTL_SECONDS }
  );
}

function verifyAndConsumeState(stateToken) {
  const secret = getStateSecret();
  if (!secret) {
    throw new Error("JWT_SECRET must be set to verify bank authorization state.");
  }

  const decoded = jwt.verify(stateToken, secret);
  if (!decoded || decoded.type !== "bank_aa_consent_state" || !decoded.nonce || !decoded.userId) {
    const err = new Error("Invalid bank authorization state payload.");
    err.statusCode = 400;
    throw err;
  }

  if (consumedBankNonces.has(decoded.nonce)) {
    const err = new Error("Authorization state token has already been used.");
    err.statusCode = 409;
    throw err;
  }

  consumedBankNonces.set(decoded.nonce, Date.now() + STATE_TTL_SECONDS * 1000);
  return decoded;
}

async function initiateConsentConnection(userId, params) {
  const provider = getProviderMeta(params.provider);
  if (!provider) {
    const err = new Error("Unsupported bank data provider.");
    err.statusCode = 400;
    throw err;
  }

  if (!provider.isAvailable()) {
    const err = new Error(provider.availabilityReason());
    err.code = "PROVIDER_NOT_CONFIGURED";
    err.statusCode = 503;
    throw err;
  }

  const externalReference = generateReference("bconn");
  const consentReference = generateReference("bcons");
  const expiresAt = new Date(Date.now() + params.consentValidityDays * 24 * 60 * 60 * 1000);
  const encryptedRef = safeEncryptReference(`${provider.id}:${externalReference}:${consentReference}`);

  const conn = await db.getConnection();
  let connectionId;
  try {
    await conn.beginTransaction();

    const [connResult] = await conn.query(
      `INSERT INTO bank_connections
         (user_id, provider, mode, external_reference, provider_reference_encrypted, status)
       VALUES (?, ?, ?, ?, ?, 'Pending')`,
      [userId, provider.id, provider.mode, externalReference, encryptedRef]
    );
    connectionId = connResult.insertId;

    await conn.query(
      `INSERT INTO bank_consents
         (connection_id, user_id, consent_reference, purpose, data_from, data_to, fetch_frequency, status, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'Pending', ?)`,
      [
        connectionId,
        userId,
        consentReference,
        params.purpose,
        params.dataFrom,
        params.dataTo,
        params.fetchFrequency,
        expiresAt,
      ]
    );

    await conn.commit();
  } catch (err) {
    await conn.rollback();
    throw err;
  } finally {
    conn.release();
  }

  const stateToken = issueSignedConsentState({
    userId,
    connectionId,
    consentReference,
    provider: provider.id,
  });

  const redirect = buildConsentRedirectUrl({
    providerId: provider.id,
    stateToken,
    consentReference,
    redirectOrigin: params.redirectOrigin,
  });

  return {
    connectionId,
    provider: provider.id,
    mode: provider.mode,
    status: "Pending",
    consentReference,
    externalReference,
    expiresAt: expiresAt.toISOString(),
    authorizationUrl: redirect.authorizationUrl,
    disclosure: buildConsentDisclosure(params),
  };
}

async function finalizeConsentCallback({ state, status, selectedAccountIds = null }) {
  const decoded = verifyAndConsumeState(state);
  const { userId, connectionId, consentReference, provider } = decoded;

  const [connRows] = await db.query(
    `SELECT id, user_id, provider, mode, external_reference, status
     FROM bank_connections
     WHERE id = ? AND user_id = ?
     LIMIT 1`,
    [connectionId, userId]
  );

  if (!connRows.length) {
    const err = new Error("Bank connection record not found for authorization callback.");
    err.statusCode = 404;
    throw err;
  }

  const connection = connRows[0];
  const isApproved = status === "approved" || status === "active";

  if (!isApproved) {
    await db.query(
      `UPDATE bank_connections SET status = 'Revoked', revoked_at = NOW(), last_error = ? WHERE id = ? AND user_id = ?`,
      [`Authorization ${status} by user or provider`, connectionId, userId]
    );
    await db.query(
      `UPDATE bank_consents SET status = 'Revoked', revoked_at = NOW() WHERE connection_id = ? AND user_id = ?`,
      [connectionId, userId]
    );
    return {
      authorized: false,
      status: "Cancelled",
      connectionId,
      provider: connection.provider,
      mode: connection.mode,
      accounts: [],
    };
  }

  // Only confirm Active after provider account linkage succeeds
  const accounts = fetchProviderAuthorizedAccounts({
    providerId: provider,
    userId,
  });

  const selectedSet = Array.isArray(selectedAccountIds) && selectedAccountIds.length > 0
    ? new Set(selectedAccountIds)
    : null;

  const dbConn = await db.getConnection();
  try {
    await dbConn.beginTransaction();

    await dbConn.query(
      `UPDATE bank_connections
       SET status = 'Active', last_error = NULL, revoked_at = NULL
       WHERE id = ? AND user_id = ?`,
      [connectionId, userId]
    );

    await dbConn.query(
      `UPDATE bank_consents
       SET status = 'Active', revoked_at = NULL
       WHERE connection_id = ? AND user_id = ? AND consent_reference = ?`,
      [connectionId, userId, consentReference]
    );

    for (const acct of accounts) {
      const isSelected = selectedSet ? (selectedSet.has(acct.externalAccountId) ? 1 : 0) : 1;
      await dbConn.query(
        `INSERT INTO bank_accounts
           (connection_id, user_id, external_account_id, masked_account_number, account_type, bank_name, is_selected, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'Active')
         ON DUPLICATE KEY UPDATE
           masked_account_number = VALUES(masked_account_number),
           account_type = VALUES(account_type),
           bank_name = VALUES(bank_name),
           is_selected = VALUES(is_selected),
           status = 'Active'`,
        [
          connectionId,
          userId,
          acct.externalAccountId,
          acct.maskedAccountNumber,
          acct.accountType || "Savings",
          acct.bankName,
          isSelected,
        ]
      );
    }

    await dbConn.commit();
  } catch (err) {
    await dbConn.rollback();
    throw err;
  } finally {
    dbConn.release();
  }

  const [savedAccounts] = await db.query(
    `SELECT id, connection_id, masked_account_number, account_type, bank_name, is_selected, status
     FROM bank_accounts
     WHERE connection_id = ? AND user_id = ?
     ORDER BY id ASC`,
    [connectionId, userId]
  );

  return {
    authorized: true,
    status: "Active",
    connectionId,
    provider: connection.provider,
    mode: connection.mode,
    consentReference,
    accounts: savedAccounts.map((a) => ({
      ...a,
      is_selected: Boolean(a.is_selected),
    })),
  };
}

async function expireStaleConsentsForUser(userId) {
  await db.query(
    `UPDATE bank_consents bc
     JOIN bank_connections conn ON conn.id = bc.connection_id
     SET bc.status = 'Expired',
         conn.status = CASE WHEN conn.status = 'Active' THEN 'Expired' ELSE conn.status END
     WHERE bc.user_id = ?
       AND bc.status = 'Active'
       AND bc.expires_at <= NOW()`,
    [userId]
  );
}

async function revokeBankConnection(userId, connectionId) {
  const [rows] = await db.query(
    `SELECT id, provider, mode, status FROM bank_connections WHERE id = ? AND user_id = ? LIMIT 1`,
    [connectionId, userId]
  );
  if (!rows.length) {
    const err = new Error("Bank connection not found.");
    err.statusCode = 404;
    throw err;
  }

  const dbConn = await db.getConnection();
  try {
    await dbConn.beginTransaction();

    await dbConn.query(
      `UPDATE bank_connections
       SET status = 'Revoked', revoked_at = NOW()
       WHERE id = ? AND user_id = ?`,
      [connectionId, userId]
    );
    await dbConn.query(
      `UPDATE bank_consents
       SET status = 'Revoked', revoked_at = NOW()
       WHERE connection_id = ? AND user_id = ?`,
      [connectionId, userId]
    );
    await dbConn.query(
      `UPDATE bank_accounts
       SET status = 'Inactive', is_selected = 0
       WHERE connection_id = ? AND user_id = ?`,
      [connectionId, userId]
    );

    await dbConn.commit();
  } catch (err) {
    await dbConn.rollback();
    throw err;
  } finally {
    dbConn.release();
  }

  return {
    disconnected: true,
    connectionId: Number(connectionId),
    status: "Revoked",
  };
}

module.exports = {
  buildConsentDisclosure,
  initiateConsentConnection,
  finalizeConsentCallback,
  expireStaleConsentsForUser,
  revokeBankConnection,
};
