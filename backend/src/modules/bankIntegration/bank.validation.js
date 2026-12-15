const ALLOWED_FREQUENCIES = new Set(["DAILY", "WEEKLY", "MONTHLY", "ONE_TIME"]);

function parsePositiveInt(val) {
  const num = Number(val);
  return Number.isInteger(num) && num > 0 ? num : null;
}

function isIsoDate(str) {
  if (typeof str !== "string") return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str.trim())) return false;
  const d = new Date(`${str.trim()}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === str.trim();
}

function validateConnectPayload(body = {}) {
  const errors = [];
  const provider = String(body.provider || "").trim();
  if (!provider) {
    errors.push("Provider selection is required.");
  }

  const now = new Date();
  const defaultTo = now.toISOString().slice(0, 10);
  const fromDateObj = new Date(now);
  fromDateObj.setUTCMonth(fromDateObj.getUTCMonth() - 13);
  const defaultFrom = fromDateObj.toISOString().slice(0, 10);

  const dataFrom = body.dataFrom ? String(body.dataFrom).trim() : defaultFrom;
  const dataTo = body.dataTo ? String(body.dataTo).trim() : defaultTo;

  if (!isIsoDate(dataFrom)) {
    errors.push("dataFrom must be a valid YYYY-MM-DD date.");
  }
  if (!isIsoDate(dataTo)) {
    errors.push("dataTo must be a valid YYYY-MM-DD date.");
  }
  if (isIsoDate(dataFrom) && isIsoDate(dataTo) && dataFrom > dataTo) {
    errors.push("dataFrom cannot be later than dataTo.");
  }

  const fetchFrequency = String(body.fetchFrequency || "DAILY").toUpperCase().trim();
  if (!ALLOWED_FREQUENCIES.has(fetchFrequency)) {
    errors.push("fetchFrequency must be one of DAILY, WEEKLY, MONTHLY, or ONE_TIME.");
  }

  const purpose = String(
    body.purpose || "Detect recurring subscriptions and regular financial obligations from consented transactions."
  )
    .trim()
    .slice(0, 255);

  const consentValidityDays = parsePositiveInt(body.consentValidityDays) || 90;
  if (consentValidityDays > 365) {
    errors.push("consentValidityDays cannot exceed 365 days.");
  }

  const redirectOrigin =
    typeof body.redirectOrigin === "string" && /^https?:\/\/[a-z0-9.:-]+$/i.test(body.redirectOrigin.trim())
      ? body.redirectOrigin.trim().replace(/\/$/, "")
      : null;

  return {
    valid: errors.length === 0,
    errors,
    data: {
      provider,
      dataFrom,
      dataTo,
      fetchFrequency,
      purpose,
      consentValidityDays,
      redirectOrigin,
    },
  };
}

function validateCallbackParams(input = {}) {
  const errors = [];
  const state = typeof input.state === "string" ? input.state.trim() : "";
  const status = String(input.status || input.consentStatus || "").trim().toLowerCase();

  if (!state) {
    errors.push("Missing signed authorization state token.");
  }
  if (!["approved", "active", "cancelled", "canceled", "rejected", "failed"].includes(status)) {
    errors.push("Invalid authorization callback status.");
  }

  const consentReference = input.consentReference ? String(input.consentReference).trim() : null;
  const externalReference = input.externalReference ? String(input.externalReference).trim() : null;
  const selectedAccountIds = Array.isArray(input.selectedAccountIds)
    ? input.selectedAccountIds.map((v) => String(v).trim()).filter(Boolean)
    : null;

  return {
    valid: errors.length === 0,
    errors,
    data: {
      state,
      status: status === "canceled" ? "cancelled" : status,
      consentReference,
      externalReference,
      selectedAccountIds,
    },
  };
}

function validateSyncPayload(body = {}) {
  const errors = [];
  const connectionId = body.connectionId !== undefined ? parsePositiveInt(body.connectionId) : null;
  if (body.connectionId !== undefined && !connectionId) {
    errors.push("connectionId must be a positive integer.");
  }

  const accountIds = Array.isArray(body.accountIds)
    ? body.accountIds.map(parsePositiveInt).filter(Boolean)
    : null;

  return {
    valid: errors.length === 0,
    errors,
    data: { connectionId, accountIds },
  };
}

function validateWebhookPayload(body = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { valid: false, errors: ["Webhook body must be a JSON object."] };
  }
  const eventType = String(body.eventType || body.event || "").trim().toUpperCase();
  const consentReference = body.consentReference ? String(body.consentReference).trim() : null;
  const externalReference = body.externalReference ? String(body.externalReference).trim() : null;

  if (!eventType) {
    return { valid: false, errors: ["Webhook eventType is required."] };
  }
  if (!consentReference && !externalReference) {
    return { valid: false, errors: ["Either consentReference or externalReference is required."] };
  }

  return {
    valid: true,
    errors: [],
    data: {
      eventType,
      consentReference,
      externalReference,
      mode: body.mode === "live" ? "live" : "sandbox",
      reason: body.reason ? String(body.reason).slice(0, 255) : null,
      accounts: Array.isArray(body.accounts) ? body.accounts : null,
    },
  };
}

module.exports = {
  parsePositiveInt,
  isIsoDate,
  validateConnectPayload,
  validateCallbackParams,
  validateSyncPayload,
  validateWebhookPayload,
};
