const { pool: db } = require("../config/db");

// Currencies officially supported out of the box in the quick selector
const SUPPORTED_BASE_CURRENCIES = [
  "INR", "USD", "EUR", "GBP", "CAD", "AUD", "JPY", "CHF", "SGD", "AED", "CNY", "NZD", "SEK", "BRL"
];

// Open Exchange Rates / open.er-api.com supported ISO 4217 currencies
const PROVIDER_SUPPORTED_ISO = new Set([
  "AED", "AFN", "ALL", "AMD", "ANG", "AOA", "ARS", "AUD", "AWG", "AZN", "BAM", "BBD", "BDT",
  "BGN", "BHD", "BIF", "BMD", "BND", "BOB", "BRL", "BSD", "BTN", "BWP", "BYN", "BZD", "CAD",
  "CDF", "CHF", "CLP", "CNY", "COP", "CRC", "CUP", "CVE", "CZK", "DJF", "DKK", "DOP", "DZD",
  "EGP", "ERN", "ETB", "EUR", "FJD", "FKP", "FOK", "GBP", "GEL", "GGP", "GHS", "GIP", "GMD",
  "GNF", "GTQ", "GYD", "HKD", "HNL", "HRK", "HTG", "HUF", "IDR", "ILS", "IMP", "INR", "IQD",
  "IRR", "ISK", "JEP", "JMD", "JOD", "JPY", "KES", "KGS", "KHR", "KID", "KMF", "KRW", "KWD",
  "KYD", "KZT", "LAK", "LBP", "LKR", "LRD", "LSL", "LYD", "MAD", "MDL", "MGA", "MKD", "MMK",
  "MNT", "MOP", "MRU", "MUR", "MVR", "MWK", "MXN", "MYR", "MZN", "NAD", "NGN", "NIO", "NOK",
  "NPR", "NZD", "OMR", "PAB", "PEN", "PGK", "PHP", "PKR", "PLN", "PYG", "QAR", "RON", "RSD",
  "RUB", "RWF", "SAR", "SBD", "SCR", "SDG", "SEK", "SGD", "SHP", "SLE", "SLL", "SOS", "SRD",
  "SSP", "STN", "SYP", "SZL", "THB", "TJS", "TMT", "TND", "TOP", "TRY", "TTD", "TVD", "TWD",
  "TZS", "UAH", "UGX", "USD", "UYU", "UZS", "VES", "VND", "VUV", "WST", "XAF", "XCD", "XDR",
  "XOF", "XPF", "YER", "ZAR", "ZMW", "ZWL"
]);

// Detailed ISO Currency definitions
const STANDARD_CURRENCIES = {
  INR: { name: "Indian Rupee", symbol: "₹", precision: 2, locale: "en-IN" },
  USD: { name: "US Dollar", symbol: "$", precision: 2, locale: "en-US" },
  EUR: { name: "Euro", symbol: "€", precision: 2, locale: "de-DE" },
  GBP: { name: "British Pound", symbol: "£", precision: 2, locale: "en-GB" },
  CAD: { name: "Canadian Dollar", symbol: "CA$", precision: 2, locale: "en-CA" },
  AUD: { name: "Australian Dollar", symbol: "AU$", precision: 2, locale: "en-AU" },
  JPY: { name: "Japanese Yen", symbol: "¥", precision: 0, locale: "ja-JP" },
  CHF: { name: "Swiss Franc", symbol: "CHF", precision: 2, locale: "de-CH" },
  SGD: { name: "Singapore Dollar", symbol: "SG$", precision: 2, locale: "en-SG" },
  AED: { name: "UAE Dirham", symbol: "د.إ", precision: 2, locale: "ar-AE" },
  CNY: { name: "Chinese Yuan", symbol: "¥", precision: 2, locale: "zh-CN" },
  NZD: { name: "New Zealand Dollar", symbol: "NZ$", precision: 2, locale: "en-NZ" },
  SEK: { name: "Swedish Krona", symbol: "kr", precision: 2, locale: "sv-SE" },
  BRL: { name: "Brazilian Real", symbol: "R$", precision: 2, locale: "pt-BR" },
  HKD: { name: "Hong Kong Dollar", symbol: "HK$", precision: 2, locale: "zh-HK" },
  KRW: { name: "South Korean Won", symbol: "₩", precision: 0, locale: "ko-KR" },
  MXN: { name: "Mexican Peso", symbol: "MX$", precision: 2, locale: "es-MX" },
  NOK: { name: "Norwegian Krone", symbol: "kr", precision: 2, locale: "nb-NO" },
  PLN: { name: "Polish Zloty", symbol: "zł", precision: 2, locale: "pl-PL" },
  RUB: { name: "Russian Ruble", symbol: "₽", precision: 2, locale: "ru-RU" },
  SAR: { name: "Saudi Riyal", symbol: "﷼", precision: 2, locale: "ar-SA" },
  TRY: { name: "Turkish Lira", symbol: "₺", precision: 2, locale: "tr-TR" },
  ZAR: { name: "South African Rand", symbol: "R", precision: 2, locale: "en-ZA" },
  THB: { name: "Thai Baht", symbol: "฿", precision: 2, locale: "th-TH" },
  IDR: { name: "Indonesian Rupiah", symbol: "Rp", precision: 0, locale: "id-ID" },
  MYR: { name: "Malaysian Ringgit", symbol: "RM", precision: 2, locale: "ms-MY" },
  PHP: { name: "Philippine Peso", symbol: "₱", precision: 2, locale: "en-PH" },
  VND: { name: "Vietnamese Dong", symbol: "₫", precision: 0, locale: "vi-VN" },
  CZK: { name: "Czech Koruna", symbol: "Kč", precision: 2, locale: "cs-CZ" },
  DKK: { name: "Danish Krone", symbol: "kr", precision: 2, locale: "da-DK" },
  HUF: { name: "Hungarian Forint", symbol: "Ft", precision: 0, locale: "hu-HU" },
  ILS: { name: "Israeli Shekel", symbol: "₪", precision: 2, locale: "he-IL" },
  CLP: { name: "Chilean Peso", symbol: "CLP$", precision: 0, locale: "es-CL" },
  TWD: { name: "New Taiwan Dollar", symbol: "NT$", precision: 2, locale: "zh-TW" },
  ARS: { name: "Argentine Peso", symbol: "AR$", precision: 2, locale: "es-AR" },
  EGP: { name: "Egyptian Pound", symbol: "E£", precision: 2, locale: "ar-EG" },
  PKR: { name: "Pakistani Rupee", symbol: "₨", precision: 2, locale: "ur-PK" },
  BDT: { name: "Bangladeshi Taka", symbol: "৳", precision: 2, locale: "bn-BD" },
  NGN: { name: "Nigerian Naira", symbol: "₦", precision: 2, locale: "en-NG" },
  KWD: { name: "Kuwaiti Dinar", symbol: "KD", precision: 3, locale: "ar-KW" },
};

// In-Memory L1 Cache: baseCurrency -> { rates, rateDate, fetchedAt, source, isStale }
const memoryCache = new Map();

const CACHE_TTL_MS = (Number(process.env.FX_CACHE_TTL_HOURS) || 12) * 60 * 60 * 1000;
const DB_STALE_THRESHOLD_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Standardize and validate currency codes
 * Accepts standard 3-letter ISO codes and custom 2-10 character alphanumeric codes
 */
function normalizeCurrencyCode(currency) {
  if (!currency || typeof currency !== "string") return null;
  const cleaned = currency.trim().toUpperCase();
  // Common symbol/alias mapping
  if (cleaned === "₹" || cleaned === "RS" || cleaned === "RUPEE" || cleaned === "RUPEES") return "INR";
  if (cleaned === "$" || cleaned === "US$" || cleaned === "BUCKS") return "USD";
  if (cleaned === "€" || cleaned === "EURO") return "EUR";
  if (cleaned === "£" || cleaned === "POUND") return "GBP";
  if (cleaned === "¥" || cleaned === "YEN") return "JPY";
  if (/^[A-Z0-9]{2,10}$/.test(cleaned)) return cleaned;
  return null;
}

/**
 * Check whether a currency code is supported by the live exchange rate provider
 */
function isProviderSupported(currencyCode) {
  const normalized = normalizeCurrencyCode(currencyCode);
  if (!normalized) return false;
  return PROVIDER_SUPPORTED_ISO.has(normalized);
}

/**
 * Retrieve metadata for a currency (name, symbol, precision, support status)
 */
function getCurrencyMetadata(currencyCode) {
  const code = normalizeCurrencyCode(currencyCode);
  if (!code) return null;
  const standard = STANDARD_CURRENCIES[code];
  const supported = isProviderSupported(code);
  return {
    code,
    name: standard?.name || code,
    symbol: standard?.symbol || code,
    precision: standard?.precision !== undefined ? standard.precision : 2,
    currency_type: /^[A-Z]{3}$/.test(code) ? "iso" : "custom",
    provider_supported: supported,
  };
}

/**
 * Fetch live exchange rates from primary provider: ExchangeRate-API (open.er-api.com)
 */
async function fetchFromPrimaryProvider(baseCurrency) {
  const apiKey = process.env.EXCHANGE_RATE_API_KEY;
  const url = apiKey
    ? `https://v6.exchangerate-api.com/v6/${encodeURIComponent(apiKey)}/latest/${encodeURIComponent(baseCurrency)}`
    : `https://open.er-api.com/v6/latest/${encodeURIComponent(baseCurrency)}`;

  const response = await fetch(url, {
    signal: AbortSignal.timeout(6000),
    headers: { "Accept": "application/json" },
  });

  if (!response.ok) {
    throw new Error(`Primary FX provider HTTP error ${response.status}: ${response.statusText}`);
  }

  const data = await response.json();
  if (data.result !== "success" || !data.rates || typeof data.rates !== "object") {
    throw new Error(`Primary FX provider returned invalid payload: ${JSON.stringify(data).slice(0, 100)}`);
  }

  const rateDate = data.time_last_update_utc
    ? new Date(data.time_last_update_utc).toISOString().split("T")[0]
    : new Date().toISOString().split("T")[0];

  const rates = { ...data.rates, [baseCurrency]: 1.0 };
  return {
    rates,
    base: baseCurrency,
    rateDate,
    source: apiKey ? "v6.exchangerate-api.com" : "open.er-api.com",
    fetchedAt: new Date(),
  };
}

/**
 * Fetch live exchange rates from secondary fallback provider: Frankfurter API (api.frankfurter.dev)
 */
async function fetchFromSecondaryProvider(baseCurrency) {
  const url = `https://api.frankfurter.dev/v1/latest?base=${encodeURIComponent(baseCurrency)}`;
  const response = await fetch(url, {
    signal: AbortSignal.timeout(6000),
    headers: { "Accept": "application/json" },
  });

  if (!response.ok) {
    throw new Error(`Secondary FX provider HTTP error ${response.status}: ${response.statusText}`);
  }

  const data = await response.json();
  if (!data.rates || typeof data.rates !== "object") {
    throw new Error("Secondary FX provider returned invalid rates structure");
  }

  const rates = { ...data.rates, [baseCurrency]: 1.0 };
  return {
    rates,
    base: baseCurrency,
    rateDate: data.date || new Date().toISOString().split("T")[0],
    source: "api.frankfurter.dev",
    fetchedAt: new Date(),
  };
}

/**
 * Load cached rates from MySQL exchange_rates table
 */
async function loadRatesFromDb(baseCurrency) {
  try {
    const [rows] = await db.query(
      `SELECT target_currency, rate, rate_date, source, fetched_at
       FROM exchange_rates
       WHERE base_currency = ?`,
      [baseCurrency]
    );

    if (!rows || rows.length === 0) return null;

    const rates = {};
    let oldestFetchedAt = new Date();
    let newestFetchedAt = new Date(0);
    let rateDate = null;
    let source = "db_cache";

    for (const row of rows) {
      rates[row.target_currency] = Number(row.rate);
      const fetchedTime = new Date(row.fetched_at);
      if (fetchedTime > newestFetchedAt) newestFetchedAt = fetchedTime;
      if (fetchedTime < oldestFetchedAt) oldestFetchedAt = fetchedTime;
      if (!rateDate && row.rate_date) {
        rateDate = row.rate_date instanceof Date ? row.rate_date.toISOString().split("T")[0] : String(row.rate_date);
      }
      if (row.source) source = row.source;
    }

    rates[baseCurrency] = 1.0;
    const ageMs = Date.now() - newestFetchedAt.getTime();
    const isFresh = ageMs < DB_STALE_THRESHOLD_MS;

    return {
      rates,
      base: baseCurrency,
      rateDate: rateDate || new Date().toISOString().split("T")[0],
      source,
      fetchedAt: newestFetchedAt,
      isFresh,
      isStale: !isFresh,
    };
  } catch (err) {
    console.error(`[FX Service] Error reading exchange_rates from DB for ${baseCurrency}:`, err.message);
    return null;
  }
}

/**
 * Persist freshly fetched rates into MySQL exchange_rates table
 */
async function persistRatesToDb(baseCurrency, rates, rateDate, source) {
  try {
    const entries = Object.entries(rates).filter(([curr, rate]) => {
      return /^[A-Z0-9]{2,10}$/.test(curr) && typeof rate === "number" && !isNaN(rate) && rate > 0;
    });

    if (entries.length === 0) return;

    const chunkSize = 80;
    for (let i = 0; i < entries.length; i += chunkSize) {
      const chunk = entries.slice(i, i + chunkSize);
      const values = [];
      const placeholders = chunk.map(([targetCurrency, rate]) => {
        values.push(baseCurrency, targetCurrency, rate, rateDate, source);
        return "(?, ?, ?, ?, ?)";
      }).join(", ");

      await db.query(
        `INSERT INTO exchange_rates (base_currency, target_currency, rate, rate_date, source)
         VALUES ${placeholders}
         ON DUPLICATE KEY UPDATE
           rate = VALUES(rate),
           rate_date = VALUES(rate_date),
           source = VALUES(source),
           fetched_at = CURRENT_TIMESTAMP`,
        values
      );
    }
  } catch (err) {
    console.error(`[FX Service] Failed to persist exchange rates for ${baseCurrency} to DB:`, err.message);
  }
}

// ============================================================================
// CUSTOM CURRENCIES DATABASE OPERATIONS
// ============================================================================

/**
 * Fetch all custom currencies configured by a specific user
 */
async function getUserCustomCurrencies(userId) {
  if (!userId) return [];
  try {
    const [rows] = await db.query(
      `SELECT
        id,
        user_id,
        code,
        name,
        symbol,
        decimal_precision,
        currency_type,
        provider_supported,
        manual_rate,
        rate_source,
        rate_updated_at,
        created_at,
        updated_at
      FROM user_currencies
      WHERE user_id = ?
      ORDER BY created_at ASC`,
      [userId]
    );
    return rows.map((r) => ({
      ...r,
      provider_supported: Boolean(r.provider_supported),
      manual_rate: r.manual_rate !== null ? Number(r.manual_rate) : null,
      decimal_precision: Number(r.decimal_precision) || 2,
    }));
  } catch (err) {
    console.error(`[FX Service] Error fetching custom currencies for user ${userId}:`, err.message);
    return [];
  }
}

/**
 * Add a custom or missing currency for a specific user
 */
async function addUserCurrency(userId, { code, name, symbol, decimal_precision = 2, currency_type, manual_rate = null }) {
  if (!userId) {
    throw new Error("User ID is required to add a custom currency.");
  }

  const normalizedCode = normalizeCurrencyCode(code);
  if (!normalizedCode) {
    const err = new Error("Invalid currency code. Code must be 2 to 10 alphanumeric characters.");
    err.status = 400;
    throw err;
  }

  const cleanName = String(name || normalizedCode).trim().slice(0, 100);
  const cleanSymbol = String(symbol || normalizedCode).trim().slice(0, 10);
  const precision = Math.max(0, Math.min(8, Number(decimal_precision) || 2));

  // Check if currency already exists for this user
  const [existing] = await db.query(
    "SELECT id, code FROM user_currencies WHERE user_id = ? AND code = ?",
    [userId, normalizedCode]
  );
  if (existing.length > 0) {
    const err = new Error(`Currency ${normalizedCode} is already added in your account.`);
    err.status = 409;
    throw err;
  }

  // Determine provider support and currency type
  const isSupported = isProviderSupported(normalizedCode);
  const detectedType = currency_type === "custom" || !/^[A-Z]{3}$/.test(normalizedCode) ? "custom" : (currency_type || "iso");

  let parsedRate = null;
  let rateSource = "live";

  if (manual_rate !== null && manual_rate !== undefined && String(manual_rate).trim() !== "") {
    const numRate = Number(manual_rate);
    if (isNaN(numRate) || numRate <= 0) {
      const err = new Error("Manual exchange rate must be a positive number.");
      err.status = 400;
      throw err;
    }
    parsedRate = numRate;
    rateSource = "manual";
  } else if (!isSupported) {
    rateSource = "unsupported";
  }

  const [result] = await db.query(
    `INSERT INTO user_currencies (
      user_id, code, name, symbol, decimal_precision, currency_type, provider_supported, manual_rate, rate_source, rate_updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      normalizedCode,
      cleanName,
      cleanSymbol,
      precision,
      detectedType,
      isSupported ? 1 : 0,
      parsedRate,
      rateSource,
      parsedRate ? new Date() : null,
    ]
  );

  return {
    id: result.insertId,
    user_id: userId,
    code: normalizedCode,
    name: cleanName,
    symbol: cleanSymbol,
    decimal_precision: precision,
    currency_type: detectedType,
    provider_supported: isSupported,
    manual_rate: parsedRate,
    rate_source: rateSource,
    rate_updated_at: parsedRate ? new Date().toISOString() : null,
  };
}

/**
 * Update a user's custom currency
 */
async function updateUserCurrency(userId, currencyId, { name, symbol, decimal_precision, manual_rate }) {
  if (!userId || !currencyId) {
    throw new Error("User ID and Currency ID are required.");
  }

  const [existingRows] = await db.query(
    "SELECT * FROM user_currencies WHERE id = ? AND user_id = ?",
    [currencyId, userId]
  );
  if (!existingRows || existingRows.length === 0) {
    const err = new Error("Currency not found or you do not have permission to modify it.");
    err.status = 404;
    throw err;
  }

  const existing = existingRows[0];
  const cleanName = name !== undefined ? String(name).trim().slice(0, 100) : existing.name;
  const cleanSymbol = symbol !== undefined ? String(symbol).trim().slice(0, 10) : existing.symbol;
  const precision = decimal_precision !== undefined
    ? Math.max(0, Math.min(8, Number(decimal_precision) || 2))
    : existing.decimal_precision;

  let parsedRate = existing.manual_rate;
  let rateSource = existing.rate_source;
  let rateUpdatedAt = existing.rate_updated_at;

  if (manual_rate !== undefined) {
    if (manual_rate === null || String(manual_rate).trim() === "") {
      parsedRate = null;
      rateSource = existing.provider_supported ? "live" : "unsupported";
      rateUpdatedAt = null;
    } else {
      const numRate = Number(manual_rate);
      if (isNaN(numRate) || numRate <= 0) {
        const err = new Error("Manual exchange rate must be a positive number.");
        err.status = 400;
        throw err;
      }
      parsedRate = numRate;
      rateSource = "manual";
      rateUpdatedAt = new Date();
    }
  }

  await db.query(
    `UPDATE user_currencies
     SET name = ?, symbol = ?, decimal_precision = ?, manual_rate = ?, rate_source = ?, rate_updated_at = ?
     WHERE id = ? AND user_id = ?`,
    [cleanName, cleanSymbol, precision, parsedRate, rateSource, rateUpdatedAt, currencyId, userId]
  );

  return {
    id: Number(currencyId),
    user_id: userId,
    code: existing.code,
    name: cleanName,
    symbol: cleanSymbol,
    decimal_precision: precision,
    currency_type: existing.currency_type,
    provider_supported: Boolean(existing.provider_supported),
    manual_rate: parsedRate !== null ? Number(parsedRate) : null,
    rate_source: rateSource,
    rate_updated_at: rateUpdatedAt ? new Date(rateUpdatedAt).toISOString() : null,
  };
}

/**
 * Delete a user's custom currency with safety reversion if it was active
 */
async function deleteUserCurrency(userId, currencyId) {
  if (!userId || !currencyId) {
    throw new Error("User ID and Currency ID are required.");
  }

  const [existingRows] = await db.query(
    "SELECT code FROM user_currencies WHERE id = ? AND user_id = ?",
    [currencyId, userId]
  );
  if (!existingRows || existingRows.length === 0) {
    const err = new Error("Currency not found or already deleted.");
    err.status = 404;
    throw err;
  }

  const deletedCode = existingRows[0].code;

  // If user currently has this deleted currency set as their active base currency, revert safely to INR
  const [userRows] = await db.query("SELECT base_currency FROM users WHERE id = ?", [userId]);
  let revertedBase = false;
  if (userRows[0]?.base_currency === deletedCode) {
    await db.query("UPDATE users SET base_currency = 'INR' WHERE id = ?", [userId]);
    revertedBase = true;
  }

  await db.query("DELETE FROM user_currencies WHERE id = ? AND user_id = ?", [currencyId, userId]);

  return {
    success: true,
    deleted_id: Number(currencyId),
    deleted_code: deletedCode,
    reverted_base_currency: revertedBase ? "INR" : null,
  };
}

/**
 * Check whether a currency code is supported by the provider, valid ISO, or custom
 */
function checkCurrencySupport(currencyCode) {
  const normalized = normalizeCurrencyCode(currencyCode);
  if (!normalized) {
    return {
      valid: false,
      code: currencyCode,
      message: "Invalid currency code. Must be 2-10 alphanumeric characters.",
    };
  }

  const isSupported = isProviderSupported(normalized);
  const metadata = STANDARD_CURRENCIES[normalized];

  return {
    valid: true,
    code: normalized,
    currency_type: metadata ? "iso" : "custom",
    provider_supported: isSupported,
    suggested_name: metadata?.name || normalized,
    suggested_symbol: metadata?.symbol || normalized,
    suggested_precision: metadata?.precision !== undefined ? metadata.precision : 2,
    message: isSupported
      ? `Live exchange rates are available for ${normalized}.`
      : `Live rates are not available for ${normalized}. You can configure a manual exchange rate.`,
  };
}

// ============================================================================
// EXCHANGE RATES FETCHING WITH USER CUSTOM CURRENCIES INTEGRATION
// ============================================================================

/**
 * Retrieve exchange rates for a given base currency with multi-tier caching, failover & custom rates
 */
async function getExchangeRates(requestedBase = "INR", userId = null) {
  const baseCurrency = normalizeCurrencyCode(requestedBase) || "INR";

  // Load user's custom currencies if user ID is provided
  const userCustomCurrencies = userId ? await getUserCustomCurrencies(userId) : [];
  const customMap = new Map();
  for (const c of userCustomCurrencies) {
    customMap.set(c.code, c);
  }

  // Check if baseCurrency itself is a custom currency
  const isCustomBase = customMap.has(baseCurrency);
  const customBaseDef = isCustomBase ? customMap.get(baseCurrency) : null;

  // If baseCurrency is an unsupported custom currency with no manual rate, conversion cannot proceed
  if (isCustomBase && !customBaseDef.provider_supported && (!customBaseDef.manual_rate || customBaseDef.manual_rate <= 0)) {
    return {
      success: false,
      base_currency: baseCurrency,
      rates: null,
      rate_date: null,
      source: "custom_unsupported",
      last_updated_at: null,
      is_stale: false,
      rate_types: {},
      error: "MANUAL_RATE_REQUIRED",
      message: `Currency ${baseCurrency} is not supported by live providers and has no manual rate configured.`,
    };
  }

  // Determine underlying provider base currency
  // If base is a custom currency with manual rate pegged to USD (or another ISO currency):
  const providerBase = isCustomBase ? (customBaseDef.provider_supported ? baseCurrency : "USD") : baseCurrency;

  let baseResult = null;

  // Tier 1: Check In-Memory L1 Cache
  const cached = memoryCache.get(providerBase);
  if (cached && (Date.now() - cached.fetchedAt.getTime() < CACHE_TTL_MS)) {
    baseResult = {
      success: true,
      base_currency: providerBase,
      rates: { ...cached.rates },
      rate_date: cached.rateDate,
      source: cached.source,
      last_updated_at: cached.fetchedAt.toISOString(),
      is_stale: false,
    };
  }

  // Tier 2: Check Database Cache for freshness
  if (!baseResult) {
    const dbResult = await loadRatesFromDb(providerBase);
    if (dbResult && dbResult.isFresh) {
      memoryCache.set(providerBase, {
        rates: dbResult.rates,
        rateDate: dbResult.rateDate,
        fetchedAt: dbResult.fetchedAt,
        source: dbResult.source,
      });
      baseResult = {
        success: true,
        base_currency: providerBase,
        rates: { ...dbResult.rates },
        rate_date: dbResult.rateDate,
        source: dbResult.source,
        last_updated_at: dbResult.fetchedAt.toISOString(),
        is_stale: false,
      };
    }
  }

  // Tier 3: Fetch from Live Provider
  if (!baseResult) {
    let liveResult = null;
    try {
      liveResult = await fetchFromPrimaryProvider(providerBase);
    } catch (primaryErr) {
      console.warn(`[FX Service] Primary provider failed for ${providerBase}: ${primaryErr.message}. Attempting secondary fallback...`);
      try {
        liveResult = await fetchFromSecondaryProvider(providerBase);
      } catch (secondaryErr) {
        console.error(`[FX Service] Secondary provider also failed for ${providerBase}: ${secondaryErr.message}`);
      }
    }

    if (liveResult && liveResult.rates) {
      memoryCache.set(providerBase, liveResult);
      persistRatesToDb(providerBase, liveResult.rates, liveResult.rateDate, liveResult.source);
      baseResult = {
        success: true,
        base_currency: providerBase,
        rates: { ...liveResult.rates },
        rate_date: liveResult.rateDate,
        source: liveResult.source,
        last_updated_at: liveResult.fetchedAt.toISOString(),
        is_stale: false,
      };
    }
  }

  // Tier 4: Fallback to stale database cache if available
  if (!baseResult) {
    const dbResult = await loadRatesFromDb(providerBase);
    if (dbResult && dbResult.rates) {
      baseResult = {
        success: true,
        base_currency: providerBase,
        rates: { ...dbResult.rates },
        rate_date: dbResult.rateDate,
        source: `${dbResult.source} (stale_cache)`,
        last_updated_at: dbResult.fetchedAt.toISOString(),
        is_stale: true,
        stale_warning: `Using cached exchange rates from ${dbResult.rateDate}. Live rates temporarily unreachable.`,
      };
    }
  }

  // Hard failure if no rates available at all
  if (!baseResult || !baseResult.rates) {
    return {
      success: false,
      base_currency: baseCurrency,
      rates: null,
      rate_date: null,
      source: null,
      last_updated_at: null,
      is_stale: true,
      rate_types: {},
      error: "EXCHANGE_RATES_UNAVAILABLE",
      message: "Live exchange rates provider unreachable and no cached rates found. Original amounts preserved without conversion.",
    };
  }

  const finalRates = { ...baseResult.rates };
  const rateTypes = {};

  // Default all standard rates to 'live' or 'cached'
  const defaultRateType = baseResult.is_stale ? "cached" : "live";
  for (const code of Object.keys(finalRates)) {
    rateTypes[code] = defaultRateType;
  }
  rateTypes[baseCurrency] = "exact";
  finalRates[baseCurrency] = 1.0;

  // Integrate user custom currencies with manual rates
  for (const custom of userCustomCurrencies) {
    if (custom.code === baseCurrency) continue;

    if (custom.manual_rate && Number(custom.manual_rate) > 0) {
      // Manual rate specifies: 1 [CUSTOM] = manual_rate [BENCHMARK]
      // Standard benchmark is USD. If base is USD: rate = 1 / manual_rate.
      // If base is INR: 1 INR = (rate to USD) / manual_rate.
      const benchmark = "USD";
      const rateBaseToBenchmark = finalRates[benchmark] !== undefined ? finalRates[benchmark] : 1.0;
      // 1 Base = (rateBaseToBenchmark / manual_rate) CustomUnits
      const computedRate = rateBaseToBenchmark / Number(custom.manual_rate);
      finalRates[custom.code] = Math.round((computedRate + Number.EPSILON) * 100000000) / 100000000;
      rateTypes[custom.code] = "manual";
    }
  }

  return {
    success: true,
    base_currency: baseCurrency,
    rates: finalRates,
    rate_date: baseResult.rate_date,
    source: baseResult.source,
    last_updated_at: baseResult.last_updated_at,
    is_stale: baseResult.is_stale,
    stale_warning: baseResult.stale_warning || null,
    rate_types: rateTypes,
    custom_currencies: userCustomCurrencies,
  };
}

/**
 * Convert a specific amount from one currency to another using the provided rates map
 */
function convertAmount(amount, fromCurrency, toCurrency, ratesMap, options = {}) {
  const numericAmount = Number(amount);
  if (isNaN(numericAmount) || numericAmount < 0) {
    return {
      original_amount: amount,
      original_currency: fromCurrency,
      converted_amount: null,
      target_currency: toCurrency,
      rate: null,
      rate_type: null,
      is_converted: false,
      error: "INVALID_AMOUNT",
    };
  }

  const from = normalizeCurrencyCode(fromCurrency);
  const to = normalizeCurrencyCode(toCurrency);

  if (!from || !to) {
    return {
      original_amount: numericAmount,
      original_currency: fromCurrency,
      converted_amount: null,
      target_currency: toCurrency,
      rate: null,
      rate_type: null,
      is_converted: false,
      error: "INVALID_CURRENCY_CODE",
    };
  }

  // Same currency: 1.0 exact conversion
  if (from === to) {
    return {
      original_amount: numericAmount,
      original_currency: from,
      converted_amount: numericAmount,
      target_currency: to,
      rate: 1.0,
      rate_type: "exact",
      is_converted: false,
    };
  }

  if (!ratesMap || typeof ratesMap !== "object") {
    return {
      original_amount: numericAmount,
      original_currency: from,
      converted_amount: null,
      target_currency: to,
      rate: null,
      rate_type: null,
      is_converted: false,
      error: "RATE_UNAVAILABLE",
    };
  }

  // Calculate rate strictly without assuming base currency when rate is missing
  let rate = null;
  const rateFrom = Number(ratesMap[from]);
  const rateTo = Number(ratesMap[to]);

  // Case 1: 'from' is the base currency (rateFrom === 1)
  if (rateFrom === 1 && !isNaN(rateTo) && rateTo > 0) {
    rate = rateTo;
  }
  // Case 2: 'to' is the base currency (rateTo === 1)
  else if (rateTo === 1 && !isNaN(rateFrom) && rateFrom > 0) {
    rate = 1.0 / rateFrom;
  }
  // Case 3: cross-rate via intermediate base where both 'from' and 'to' are present and > 0
  else if (!isNaN(rateFrom) && !isNaN(rateTo) && rateFrom > 0 && rateTo > 0) {
    rate = rateTo / rateFrom;
  }

  if (!rate || isNaN(rate) || rate <= 0) {
    return {
      original_amount: numericAmount,
      original_currency: from,
      converted_amount: null,
      target_currency: to,
      rate: null,
      rate_type: null,
      is_converted: false,
      error: "RATE_UNAVAILABLE",
    };
  }

  const rateTypes = options.rateTypes || {};
  const rateType = rateTypes[from] === "manual" || rateTypes[to] === "manual"
    ? "manual"
    : (options.isStale ? "cached" : "live");

  const precision = options.precision !== undefined ? options.precision : (to === "JPY" || to === "KRW" ? 0 : 2);
  const factor = Math.pow(10, precision);
  const convertedAmount = Math.round((numericAmount * rate + Number.EPSILON) * factor) / factor;

  return {
    original_amount: numericAmount,
    original_currency: from,
    converted_amount: convertedAmount,
    target_currency: to,
    rate: Math.round((rate + Number.EPSILON) * 1000000) / 1000000,
    rate_type: rateType,
    is_converted: true,
  };
}

/**
 * Convert dashboard portfolio items, summaries, and spending metrics into the requested base currency
 */
function convertDashboardPortfolio(dashboardData, baseCurrency, fxResult, userCustomCurrencies = []) {
  const base = normalizeCurrencyCode(baseCurrency) || "INR";
  const rates = fxResult?.success ? fxResult.rates : null;
  const rateTypes = fxResult?.rate_types || {};

  let unconvertedCount = 0;
  const unconvertedCurrencies = new Set();

  // 1. Process and convert payment history (preserves original amount and currency)
  const convertedPayments = (dashboardData.payment_history || []).map((payment) => {
    const origAmount = Number(payment.amount) || 0;
    const rawCurrency = String(payment.currency || "").trim().toUpperCase();
    const normalizedCode = normalizeCurrencyCode(payment.currency);
    const origCurrency = normalizedCode || rawCurrency || "UNKNOWN";

    const conversion = convertAmount(origAmount, origCurrency, base, rates, {
      rateTypes,
      isStale: fxResult?.is_stale,
    });

    if (conversion.is_converted) {
      return {
        ...payment,
        original_amount: origAmount,
        original_currency: origCurrency,
        converted_amount: conversion.converted_amount,
        fx_rate: conversion.rate,
        rate_type: conversion.rate_type,
        base_currency: base,
        is_converted: true,
      };
    } else if (normalizedCode && normalizedCode === base) {
      return {
        ...payment,
        original_amount: origAmount,
        original_currency: origCurrency,
        converted_amount: origAmount,
        fx_rate: 1.0,
        rate_type: "exact",
        base_currency: base,
        is_converted: false,
      };
    } else {
      unconvertedCount += 1;
      unconvertedCurrencies.add(origCurrency);
      return {
        ...payment,
        original_amount: origAmount,
        original_currency: origCurrency,
        converted_amount: null,
        fx_rate: null,
        rate_type: null,
        base_currency: base,
        is_converted: false,
        conversion_error: conversion.error,
      };
    }
  });

  // 2. Recompute Summary in base currency (Never silently add raw amounts of different currencies together!)
  const summary = convertedPayments.reduce(
    (totals, p) => {
      const effectiveAmount = p.converted_amount !== null
        ? p.converted_amount
        : (p.original_currency === base ? p.original_amount : 0);

      totals.total_payments += 1;
      totals.total_spending += effectiveAmount;
      if (p.category === "SUBSCRIPTION" || p.payment_type === "subscription") {
        totals.total_subscriptions += effectiveAmount;
        totals.subscription_count = (totals.subscription_count || 0) + 1;
      } else if (p.category === "PAYMENT" || p.payment_type === "payment") {
        totals.regular_payment_count = (totals.regular_payment_count || 0) + 1;
      } else {
        totals.total_needs_review += effectiveAmount;
        totals.needs_review_count = (totals.needs_review_count || 0) + 1;
      }
      return totals;
    },
    {
      total_payments: 0,
      total_spending: 0,
      total_subscriptions: 0,
      total_needs_review: 0,
      subscription_count: 0,
      regular_payment_count: 0,
      needs_review_count: 0,
    }
  );

  summary.total_spending = Math.round((summary.total_spending + Number.EPSILON) * 100) / 100;
  summary.total_subscriptions = Math.round((summary.total_subscriptions + Number.EPSILON) * 100) / 100;
  summary.total_needs_review = Math.round((summary.total_needs_review + Number.EPSILON) * 100) / 100;
  summary.base_currency = base;

  // 3. Recompute Monthly Spending trajectory in base currency
  const monthlySpending = Object.values(
    convertedPayments.reduce((months, p) => {
      const paymentDate = new Date(p.created_at || p.payment_date);
      const month = `${paymentDate.getUTCFullYear()}-${String(paymentDate.getUTCMonth() + 1).padStart(2, "0")}`;
      months[month] ??= { month, total: 0 };
      const effectiveAmount = p.converted_amount !== null
        ? p.converted_amount
        : (p.original_currency === base ? p.original_amount : 0);
      months[month].total += effectiveAmount;
      return months;
    }, {})
  )
    .map((m) => ({ ...m, total: Math.round((m.total + Number.EPSILON) * 100) / 100 }))
    .sort((a, b) => a.month.localeCompare(b.month));

  // 4. Convert subscription groups
  const convertedGroups = (dashboardData.subscription_groups || []).map((group) => {
    const origAmount = Number(group.amount) || 0;
    const rawCurrency = String(group.currency || "").trim().toUpperCase();
    const normalizedCode = normalizeCurrencyCode(group.currency);
    const origCurrency = normalizedCode || rawCurrency || "UNKNOWN";
    const conversion = convertAmount(origAmount, origCurrency, base, rates, {
      rateTypes,
      isStale: fxResult?.is_stale,
    });

    let convertedAnnual = null;
    if (group.unused_evidence?.estimated_annual_cost !== undefined) {
      const annualConv = convertAmount(group.unused_evidence.estimated_annual_cost, origCurrency, base, rates, {
        rateTypes,
        isStale: fxResult?.is_stale,
      });
      convertedAnnual = annualConv.is_converted
        ? annualConv.converted_amount
        : (normalizedCode && normalizedCode === base ? group.unused_evidence.estimated_annual_cost : null);
    }

    return {
      ...group,
      original_amount: origAmount,
      original_currency: origCurrency,
      converted_amount: conversion.is_converted
        ? conversion.converted_amount
        : (normalizedCode && normalizedCode === base ? origAmount : null),
      fx_rate: conversion.rate,
      rate_type: conversion.rate_type,
      base_currency: base,
      is_converted: conversion.is_converted,
      unused_evidence: group.unused_evidence ? {
        ...group.unused_evidence,
        converted_estimated_annual_cost: convertedAnnual,
      } : group.unused_evidence,
    };
  });

  // 5. Recompute Leak Score in base currency
  let recomputedLeakScore = dashboardData.leak_score || null;
  try {
    const { computeLeakScore } = require("../utils/subscriptionIntelligence");
    recomputedLeakScore = computeLeakScore(convertedGroups, base);
  } catch (err) {
    console.warn("[FX Service] Could not recompute leak score in base currency:", err.message);
  }

  return {
    ...dashboardData,
    summary,
    monthly_spending: monthlySpending,
    payment_history: convertedPayments,
    subscription_groups: convertedGroups,
    leak_score: recomputedLeakScore,
    fx_metadata: {
      base_currency: base,
      is_converted: Boolean(fxResult?.success),
      rate_date: fxResult?.rate_date || null,
      source: fxResult?.source || null,
      last_updated_at: fxResult?.last_updated_at || null,
      is_stale: Boolean(fxResult?.is_stale),
      stale_warning: fxResult?.stale_warning || null,
      rate_types: rateTypes,
      unconverted_count: unconvertedCount,
      unconverted_currencies: Array.from(unconvertedCurrencies),
      supported_currencies: SUPPORTED_BASE_CURRENCIES,
      custom_currencies: userCustomCurrencies,
    },
  };
}

module.exports = {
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
  convertDashboardPortfolio,
  _test: {
    memoryCache,
    fetchFromPrimaryProvider,
    fetchFromSecondaryProvider,
  },
};
