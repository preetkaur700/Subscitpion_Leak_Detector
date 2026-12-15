const {
  parsePositiveInt,
  validateConnectPayload,
  validateCallbackParams,
  validateSyncPayload,
} = require("./bank.validation");
const bankService = require("./bank.service");
const { verifyBankWebhookSignature, processBankWebhookEvent } = require("./bank.webhook");

async function getProviders(req, res) {
  try {
    const data = await bankService.getProvidersOverview();
    return res.json(data);
  } catch (err) {
    return res.status(err.statusCode || 500).json({ error: err.message || "Unable to fetch bank providers." });
  }
}

async function connectBank(req, res) {
  try {
    const validation = validateConnectPayload(req.body || {});
    if (!validation.valid) {
      return res.status(400).json({ error: validation.errors.join(" ") });
    }
    const result = await bankService.initiateConsentConnection(req.user.id, validation.data);
    return res.status(201).json(result);
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      error: err.message || "Failed to initiate bank authorization.",
      code: err.code || undefined,
    });
  }
}

async function handleCallback(req, res) {
  try {
    const source = req.method === "POST" ? req.body || {} : req.query || {};
    const validation = validateCallbackParams(source);
    if (!validation.valid) {
      return res.status(400).json({ error: validation.errors.join(" ") });
    }
    const result = await bankService.finalizeConsentCallback(validation.data);
    return res.json(result);
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      error: err.message || "Failed to process bank authorization callback.",
    });
  }
}

async function getConnections(req, res) {
  try {
    const connections = await bankService.listUserConnections(req.user.id);
    return res.json({ connections });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ error: err.message || "Unable to list bank connections." });
  }
}

async function getAccounts(req, res) {
  try {
    const [accounts, connections] = await Promise.all([
      bankService.listUserAccounts(req.user.id),
      bankService.listUserConnections(req.user.id),
    ]);
    return res.json({ accounts, connections });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ error: err.message || "Unable to retrieve bank accounts." });
  }
}

async function toggleAccountSelection(req, res) {
  try {
    const accountId = parsePositiveInt(req.params.id);
    if (!accountId) {
      return res.status(400).json({ error: "Invalid bank account ID." });
    }
    const isSelected = Boolean(req.body?.is_selected ?? req.body?.selected ?? true);
    const result = await bankService.updateAccountSelection(req.user.id, accountId, isSelected);
    return res.json(result);
  } catch (err) {
    return res.status(err.statusCode || 500).json({ error: err.message || "Unable to update account selection." });
  }
}

async function getConsents(req, res) {
  try {
    const consents = await bankService.listUserConsents(req.user.id);
    return res.json({ consents });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ error: err.message || "Unable to fetch bank consents." });
  }
}

async function syncBank(req, res) {
  try {
    const validation = validateSyncPayload(req.body || {});
    if (!validation.valid) {
      return res.status(400).json({ error: validation.errors.join(" ") });
    }
    const result = await bankService.syncBankConnection({
      userId: req.user.id,
      connectionId: validation.data.connectionId,
      accountIds: validation.data.accountIds,
    });
    return res.json(result);
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      error: err.message || "Bank synchronization failed.",
      code: err.code || undefined,
    });
  }
}

async function getTransactions(req, res) {
  try {
    const data = await bankService.listUserBankTransactions(req.user.id);
    return res.json({
      transactions: data.txns,
      recurringCandidates: data.recurringCandidates,
      rejectedPatterns: data.rejectedPatterns || [],
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ error: err.message || "Unable to load bank transactions." });
  }
}

async function handleWebhook(req, res) {
  try {
    const signature = req.headers["x-bank-webhook-signature"];
    const mode = req.body?.mode === "live" ? "live" : "sandbox";
    const isValid = verifyBankWebhookSignature({
      rawBody: req.rawBody || JSON.stringify(req.body || {}),
      signature,
      mode,
    });

    if (!isValid) {
      return res.status(401).json({
        success: false,
        error: "Invalid or missing bank webhook signature.",
      });
    }

    const result = await processBankWebhookEvent(req.body || {});
    return res.status(200).json({ success: true, ...result });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      error: err.message || "Failed to process bank webhook.",
    });
  }
}

async function disconnectBank(req, res) {
  try {
    const connectionId = parsePositiveInt(req.params.id);
    if (!connectionId) {
      return res.status(400).json({ error: "Invalid bank connection ID." });
    }
    const result = await bankService.revokeBankConnection(req.user.id, connectionId);
    return res.json(result);
  } catch (err) {
    return res.status(err.statusCode || 500).json({ error: err.message || "Unable to disconnect bank connection." });
  }
}

module.exports = {
  getProviders,
  connectBank,
  handleCallback,
  getConnections,
  getAccounts,
  toggleAccountSelection,
  getConsents,
  syncBank,
  getTransactions,
  handleWebhook,
  disconnectBank,
};
