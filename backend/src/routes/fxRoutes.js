const express = require("express");
const jwt = require("jsonwebtoken");
const authMiddleware = require("../middleware/middleware");
const { pool: db } = require("../config/db");
const {
  SUPPORTED_BASE_CURRENCIES,
  PROVIDER_SUPPORTED_ISO,
  STANDARD_CURRENCIES,
  normalizeCurrencyCode,
  isProviderSupported,
  getCurrencyMetadata,
  getUserCustomCurrencies,
  addUserCurrency,
  updateUserCurrency,
  deleteUserCurrency,
  checkCurrencySupport,
  getExchangeRates,
  convertAmount,
} = require("../services/fxService");

const router = express.Router();

/**
 * Optional authentication helper: extracts user from token if present, but doesn't block unauthenticated requests
 */
async function optionalAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization || req.cookies?.token;
    if (!authHeader) return next();

    const token = authHeader.startsWith("Bearer ") ? authHeader.split(" ")[1] : authHeader;
    if (!token) return next();

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (decoded && decoded.id) {
      req.user = decoded;
    }
    next();
  } catch {
    // If token is invalid or expired, continue without user context
    next();
  }
}

/**
 * GET /api/fx/currencies
 * List all available currencies: default quick-select, user's custom currencies, and standard ISOs
 */
router.get("/currencies", optionalAuth, async (req, res) => {
  try {
    const userId = req.user?.id || null;
    const userCustomCurrencies = userId ? await getUserCustomCurrencies(userId) : [];

    const defaultCurrencies = SUPPORTED_BASE_CURRENCIES.map((code) => {
      const meta = STANDARD_CURRENCIES[code] || {};
      return {
        code,
        name: meta.name || code,
        symbol: meta.symbol || code,
        precision: meta.precision !== undefined ? meta.precision : 2,
        currency_type: "iso",
        provider_supported: true,
        is_default: true,
      };
    });

    const availableIsos = Object.entries(STANDARD_CURRENCIES).map(([code, meta]) => ({
      code,
      name: meta.name,
      symbol: meta.symbol,
      precision: meta.precision,
      currency_type: "iso",
      provider_supported: PROVIDER_SUPPORTED_ISO.has(code),
      is_default: SUPPORTED_BASE_CURRENCIES.includes(code),
    }));

    res.json({
      success: true,
      default_currencies: defaultCurrencies,
      custom_currencies: userCustomCurrencies,
      available_iso_currencies: availableIsos,
    });
  } catch (error) {
    console.error("[FX Route] GET /currencies error:", error.message);
    res.status(500).json({ error: "Failed to retrieve currency list." });
  }
});

/**
 * POST /api/fx/currencies
 * Add a custom currency or missing ISO currency for the authenticated user
 */
router.post("/currencies", authMiddleware, async (req, res) => {
  try {
    const { code, name, symbol, decimal_precision, currency_type, manual_rate } = req.body;

    if (!code || typeof code !== "string" || !code.trim()) {
      return res.status(400).json({ error: "Currency code is required." });
    }

    const createdCurrency = await addUserCurrency(req.user.id, {
      code,
      name,
      symbol,
      decimal_precision,
      currency_type,
      manual_rate,
    });

    res.status(201).json({
      success: true,
      message: `Currency ${createdCurrency.code} added successfully.`,
      currency: createdCurrency,
    });
  } catch (error) {
    console.error("[FX Route] POST /currencies error:", error.message);
    const status = error.status || 500;
    res.status(status).json({ error: error.message || "Failed to add currency." });
  }
});

/**
 * PUT /api/fx/currencies/:id
 * Update an existing custom currency for the authenticated user
 */
router.put("/currencies/:id", authMiddleware, async (req, res) => {
  try {
    const currencyId = req.params.id;
    const { name, symbol, decimal_precision, manual_rate } = req.body;

    const updated = await updateUserCurrency(req.user.id, currencyId, {
      name,
      symbol,
      decimal_precision,
      manual_rate,
    });

    res.json({
      success: true,
      message: `Currency ${updated.code} updated successfully.`,
      currency: updated,
    });
  } catch (error) {
    console.error("[FX Route] PUT /currencies/:id error:", error.message);
    const status = error.status || 500;
    res.status(status).json({ error: error.message || "Failed to update currency." });
  }
});

/**
 * DELETE /api/fx/currencies/:id
 * Delete a custom currency for the authenticated user
 */
router.delete("/currencies/:id", authMiddleware, async (req, res) => {
  try {
    const currencyId = req.params.id;
    const result = await deleteUserCurrency(req.user.id, currencyId);

    res.json({
      success: true,
      message: `Currency ${result.deleted_code} deleted successfully.`,
      ...result,
    });
  } catch (error) {
    console.error("[FX Route] DELETE /currencies/:id error:", error.message);
    const status = error.status || 500;
    res.status(status).json({ error: error.message || "Failed to delete currency." });
  }
});

/**
 * GET /api/fx/check-support
 * Validate a currency code and check provider support
 */
router.get("/check-support", async (req, res) => {
  try {
    const code = req.query.code;
    if (!code) {
      return res.status(400).json({ error: "Currency code query parameter (?code=XYZ) is required." });
    }

    const check = checkCurrencySupport(code);
    res.json({
      success: true,
      ...check,
    });
  } catch (error) {
    console.error("[FX Route] GET /check-support error:", error.message);
    res.status(500).json({ error: "Failed to verify currency support." });
  }
});

/**
 * GET /api/fx/rates
 * Fetch live or cached exchange rates for the specified base currency (defaults to INR)
 * Supports user custom currencies if user token is present
 */
router.get("/rates", optionalAuth, async (req, res) => {
  try {
    const base = normalizeCurrencyCode(req.query.base || "INR");
    if (!base) {
      return res.status(400).json({ error: "Invalid base currency code. Must be a 2-10 character code." });
    }

    const userId = req.user?.id || null;
    const result = await getExchangeRates(base, userId);
    if (!result.success) {
      return res.status(503).json(result);
    }

    res.json({
      success: true,
      base: result.base_currency,
      rates: result.rates,
      rate_date: result.rate_date,
      source: result.source,
      last_updated_at: result.last_updated_at,
      is_stale: result.is_stale,
      stale_warning: result.stale_warning || null,
      rate_types: result.rate_types || {},
      supported_currencies: SUPPORTED_BASE_CURRENCIES,
      custom_currencies: result.custom_currencies || [],
    });
  } catch (error) {
    console.error("[FX Route] /rates error:", error.message);
    res.status(500).json({ error: "Failed to retrieve exchange rates." });
  }
});

/**
 * GET /api/fx/preferences
 * Retrieve authenticated user's base currency preference and custom currencies
 */
router.get("/preferences", authMiddleware, async (req, res) => {
  try {
    const [rows] = await db.query("SELECT base_currency FROM users WHERE id = ?", [req.user.id]);
    const baseCurrency = rows[0]?.base_currency || "INR";
    const customCurrencies = await getUserCustomCurrencies(req.user.id);

    res.json({
      success: true,
      base_currency: baseCurrency,
      supported_currencies: SUPPORTED_BASE_CURRENCIES,
      custom_currencies: customCurrencies,
    });
  } catch (error) {
    console.error("[FX Route] GET /preferences error:", error.message);
    res.status(500).json({ error: "Failed to retrieve currency preference." });
  }
});

/**
 * PUT /api/fx/preferences
 * Update authenticated user's base currency preference in database
 * Allows selecting any default supported currency, provider-supported ISO, or user's custom currencies
 */
router.put("/preferences", authMiddleware, async (req, res) => {
  try {
    const requested = req.body?.base_currency;
    const validated = normalizeCurrencyCode(requested);

    if (!validated) {
      return res.status(400).json({
        error: "Invalid currency code. Please provide a valid currency code.",
      });
    }

    // Check if it's in default supported currencies or provider supported ISOs
    const isDefaultOrIso = SUPPORTED_BASE_CURRENCIES.includes(validated) || isProviderSupported(validated);

    // Or if it's one of user's custom currencies
    const userCustoms = await getUserCustomCurrencies(req.user.id);
    const customMatch = userCustoms.find((c) => c.code === validated);

    if (!isDefaultOrIso && !customMatch) {
      return res.status(400).json({
        error: `Currency ${validated} is neither a supported ISO currency nor added as a custom currency in your account.`,
      });
    }

    // If it's a custom currency without manual rate or provider support, reject setting it as base
    if (customMatch && !customMatch.provider_supported && (!customMatch.manual_rate || customMatch.manual_rate <= 0)) {
      return res.status(400).json({
        error: `Custom currency ${validated} cannot be selected as base currency because it has no manual exchange rate configured.`,
      });
    }

    await db.query("UPDATE users SET base_currency = ? WHERE id = ?", [validated, req.user.id]);

    res.json({
      success: true,
      message: `Base currency updated to ${validated}.`,
      base_currency: validated,
    });
  } catch (error) {
    console.error("[FX Route] PUT /preferences error:", error.message);
    res.status(500).json({ error: "Failed to update currency preference." });
  }
});

/**
 * POST /api/fx/convert
 * Convert an arbitrary amount between two currencies server-side
 */
router.post("/convert", optionalAuth, async (req, res) => {
  try {
    const { amount, from, to } = req.body;

    if (amount === undefined || amount === null || isNaN(Number(amount)) || Number(amount) < 0) {
      return res.status(400).json({ error: "Please provide a valid non-negative numeric amount." });
    }

    const fromCode = normalizeCurrencyCode(from);
    const toCode = normalizeCurrencyCode(to);

    if (!fromCode || !toCode) {
      return res.status(400).json({ error: "Valid from and to currency codes are required." });
    }

    const userId = req.user?.id || null;
    const ratesResult = await getExchangeRates(fromCode, userId);
    if (!ratesResult.success && fromCode !== toCode) {
      return res.status(503).json({
        error: "Exchange rate service is temporarily unavailable.",
        details: ratesResult.message,
      });
    }

    const conversion = convertAmount(amount, fromCode, toCode, ratesResult.rates, {
      rateTypes: ratesResult.rate_types,
      isStale: ratesResult.is_stale,
    });

    if (!conversion.is_converted && fromCode !== toCode) {
      return res.status(422).json({
        error: `Conversion from ${fromCode} to ${toCode} could not be computed.`,
        code: conversion.error,
      });
    }

    res.json({
      success: true,
      original_amount: conversion.original_amount,
      original_currency: conversion.original_currency,
      converted_amount: conversion.converted_amount,
      target_currency: conversion.target_currency,
      rate: conversion.rate,
      rate_type: conversion.rate_type,
      rate_date: ratesResult.rate_date,
      source: ratesResult.source,
      is_stale: Boolean(ratesResult.is_stale),
    });
  } catch (error) {
    console.error("[FX Route] /convert error:", error.message);
    res.status(500).json({ error: "Failed to convert currency." });
  }
});

module.exports = router;
