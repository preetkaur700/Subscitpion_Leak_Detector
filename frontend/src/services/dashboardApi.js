import API from "../config/api";
import { authFetch } from "./apiClient";

/**
 * Fetch payments dashboard data.
 * Uses centralized authFetch with automatic token refresh on 401.
 * Supports abort signal for duplicate request cancellation in React StrictMode.
 * Supports live base_currency parameter for multi-currency conversion.
 *
 * @param {string|null} [account=null] - Selected account filter
 * @param {object} [options={}] - Options such as signal for request cancellation, and baseCurrency
 * @returns {Promise<object>} Dashboard payload
 */
export async function getDashboard(account = null, options = {}) {
  const params = new URLSearchParams();
  if (account) params.set("account", account);
  if (options.baseCurrency) params.set("base_currency", options.baseCurrency);

  const qs = params.toString();
  const url = qs ? `${API}/payments/dashboard?${qs}` : `${API}/payments/dashboard`;

  const res = await authFetch(url, {
    signal: options.signal,
  });

  if (!res.ok) {
    let errorData = {};
    try {
      errorData = await res.json();
    } catch {}

    const err = new Error(
      errorData.error || errorData.message || `Unable to load dashboard (status ${res.status})`
    );
    err.status = res.status;
    err.data = errorData;
    throw err;
  }

  return res.json();
}

/**
 * Update authenticated user's base currency preference.
 *
 * @param {string} baseCurrency - Currency code (e.g. "INR", "USD", "EUR", or user's custom currency)
 * @returns {Promise<object>} API response
 */
export async function updateBaseCurrency(baseCurrency) {
  const res = await authFetch(`${API}/fx/preferences`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ base_currency: baseCurrency }),
  });

  if (!res.ok) {
    let errorData = {};
    try {
      errorData = await res.json();
    } catch {}
    throw new Error(errorData.error || "Failed to update currency preference.");
  }

  return res.json();
}

/**
 * Fetch available currencies: default, custom, and standard ISO currencies.
 *
 * @returns {Promise<object>} { default_currencies, custom_currencies, available_iso_currencies }
 */
export async function getCurrencies() {
  const res = await authFetch(`${API}/fx/currencies`);
  if (!res.ok) {
    let errorData = {};
    try {
      errorData = await res.json();
    } catch {}
    throw new Error(errorData.error || "Failed to fetch currencies.");
  }
  return res.json();
}

/**
 * Add a custom currency or missing ISO currency.
 *
 * @param {object} currencyData - { code, name, symbol, decimal_precision, currency_type, manual_rate }
 * @returns {Promise<object>} Created currency payload
 */
export async function addCustomCurrency(currencyData) {
  const res = await authFetch(`${API}/fx/currencies`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(currencyData),
  });

  if (!res.ok) {
    let errorData = {};
    try {
      errorData = await res.json();
    } catch {}
    const err = new Error(errorData.error || "Failed to add currency.");
    err.status = res.status;
    throw err;
  }
  return res.json();
}

/**
 * Update an existing custom currency.
 *
 * @param {string|number} id - Currency ID
 * @param {object} currencyData - { name, symbol, decimal_precision, manual_rate }
 * @returns {Promise<object>} Updated currency payload
 */
export async function updateCustomCurrency(id, currencyData) {
  const res = await authFetch(`${API}/fx/currencies/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(currencyData),
  });

  if (!res.ok) {
    let errorData = {};
    try {
      errorData = await res.json();
    } catch {}
    const err = new Error(errorData.error || "Failed to update currency.");
    err.status = res.status;
    throw err;
  }
  return res.json();
}

/**
 * Delete a custom currency.
 *
 * @param {string|number} id - Currency ID
 * @returns {Promise<object>} Result
 */
export async function deleteCustomCurrency(id) {
  const res = await authFetch(`${API}/fx/currencies/${id}`, {
    method: "DELETE",
  });

  if (!res.ok) {
    let errorData = {};
    try {
      errorData = await res.json();
    } catch {}
    const err = new Error(errorData.error || "Failed to delete currency.");
    err.status = res.status;
    throw err;
  }
  return res.json();
}

/**
 * Check whether a currency code is supported by provider or recognized as ISO.
 *
 * @param {string} code - Currency code
 * @returns {Promise<object>} Validation and support info
 */
export async function checkCurrencySupport(code) {
  const res = await fetch(`${API}/fx/check-support?code=${encodeURIComponent(code)}`);
  if (!res.ok) {
    let errorData = {};
    try {
      errorData = await res.json();
    } catch {}
    throw new Error(errorData.error || "Failed to check currency support.");
  }
  return res.json();
}

/**
 * Fetch live exchange rates for a given base currency.
 *
 * @param {string} baseCurrency - Base currency code
 * @returns {Promise<object>} Rates payload
 */
export async function getExchangeRates(baseCurrency = "INR") {
  const res = await authFetch(`${API}/fx/rates?base=${encodeURIComponent(baseCurrency)}`);
  if (!res.ok) {
    let errorData = {};
    try {
      errorData = await res.json();
    } catch {}
    throw new Error(errorData.error || "Failed to fetch exchange rates.");
  }
  return res.json();
}
