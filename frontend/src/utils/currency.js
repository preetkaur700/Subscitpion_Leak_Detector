const DEFAULT_CURRENCY = "INR";

export const SUPPORTED_BASE_CURRENCIES = [
  { code: "INR", symbol: "₹", label: "INR (₹)", name: "Indian Rupee", locale: "en-IN", precision: 2 },
  { code: "USD", symbol: "$", label: "USD ($)", name: "US Dollar", locale: "en-US", precision: 2 },
  { code: "EUR", symbol: "€", label: "EUR (€)", name: "Euro", locale: "de-DE", precision: 2 },
  { code: "GBP", symbol: "£", label: "GBP (£)", name: "British Pound", locale: "en-GB", precision: 2 },
  { code: "CAD", symbol: "CA$", label: "CAD (CA$)", name: "Canadian Dollar", locale: "en-CA", precision: 2 },
  { code: "AUD", symbol: "AU$", label: "AUD (AU$)", name: "Australian Dollar", locale: "en-AU", precision: 2 },
  { code: "JPY", symbol: "¥", label: "JPY (¥)", name: "Japanese Yen", locale: "ja-JP", precision: 0 },
  { code: "SGD", symbol: "SG$", label: "SGD (SG$)", name: "Singapore Dollar", locale: "en-SG", precision: 2 },
  { code: "AED", symbol: "AED", label: "AED (د.إ)", name: "UAE Dirham", locale: "ar-AE", precision: 2 },
  { code: "CNY", symbol: "¥", label: "CNY (¥)", name: "Chinese Yuan", locale: "zh-CN", precision: 2 },
  { code: "NZD", symbol: "NZ$", label: "NZD (NZ$)", name: "New Zealand Dollar", locale: "en-NZ", precision: 2 },
  { code: "SEK", symbol: "kr", label: "SEK (kr)", name: "Swedish Krona", locale: "sv-SE", precision: 2 },
  { code: "BRL", symbol: "R$", label: "BRL (R$)", name: "Brazilian Real", locale: "pt-BR", precision: 2 },
  { code: "CHF", symbol: "CHF", label: "CHF (Fr.)", name: "Swiss Franc", locale: "de-CH", precision: 2 },
];

export const CURRENCY_LOCALES = {
  INR: "en-IN",
  USD: "en-US",
  EUR: "de-DE",
  GBP: "en-GB",
  CAD: "en-CA",
  AUD: "en-AU",
  JPY: "ja-JP",
  SGD: "en-SG",
  AED: "en-AE",
  CNY: "zh-CN",
  NZD: "en-NZ",
  SEK: "sv-SE",
  BRL: "pt-BR",
  CHF: "de-CH",
  KRW: "ko-KR",
  IDR: "id-ID",
  VND: "vi-VN",
  CLP: "es-CL",
  HUF: "hu-HU",
  KWD: "ar-KW",
};

/**
 * Standardize currency code string
 * Handles symbols and uppercase alphanumeric 2-10 character codes
 */
export function normalizeCurrency(currency) {
  const code = String(currency || "").trim().toUpperCase();
  if (code === "₹" || code === "RS" || code === "RUPEE" || code === "RUPEES") return "INR";
  if (code === "$" || code === "US$" || code === "BUCKS") return "USD";
  if (code === "€" || code === "EURO") return "EUR";
  if (code === "£" || code === "POUND") return "GBP";
  if (code === "¥" || code === "YEN") return "JPY";
  if (code === "R$" || code === "REAIS") return "BRL";
  if (/^[A-Z0-9]{2,10}$/.test(code)) return code;
  return code && code !== "UNKNOWN" ? code : DEFAULT_CURRENCY;
}

/**
 * Get currency symbol, with custom currencies fallback
 */
export function currencySymbol(currency, customCurrencies = []) {
  const code = normalizeCurrency(currency);

  // Check custom currencies first
  const custom = customCurrencies.find((c) => c.code === code);
  if (custom?.symbol) return custom.symbol;

  // Check standard base list
  const standard = SUPPORTED_BASE_CURRENCIES.find((c) => c.code === code);
  if (standard?.symbol) return standard.symbol;

  try {
    return (
      new Intl.NumberFormat("en", {
        style: "currency",
        currency: code,
        currencyDisplay: "narrowSymbol",
      })
        .formatToParts(0)
        .find((part) => part.type === "currency")?.value || code
    );
  } catch {
    return code;
  }
}

/**
 * Get decimal precision for a currency (e.g. JPY=0, KWD=3, custom precision, default 2)
 */
export function currencyPrecision(currency, customCurrencies = []) {
  const code = normalizeCurrency(currency);
  const custom = customCurrencies.find((c) => c.code === code);
  if (custom && custom.decimal_precision !== undefined) {
    return Number(custom.decimal_precision);
  }

  const standard = SUPPORTED_BASE_CURRENCIES.find((c) => c.code === code);
  if (standard && standard.precision !== undefined) {
    return standard.precision;
  }

  if (code === "JPY" || code === "KRW" || code === "VND" || code === "IDR" || code === "CLP") {
    return 0;
  }
  if (code === "KWD" || code === "BHD" || code === "OMR") {
    return 3;
  }
  return 2;
}

/**
 * Format currency amount with locale, symbol, and precision
 */
export function formatCurrency(amount, currency, customLocale = null, customCurrencies = []) {
  const code = normalizeCurrency(currency);
  const locale = customLocale || CURRENCY_LOCALES[code] || "en-IN";
  const num = Number(amount) || 0;
  const fractionDigits = currencyPrecision(code, customCurrencies);

  // If currency is a known standard ISO currency that Intl supports
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency: code,
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    }).format(num);
  } catch {
    // Graceful fallback for custom currencies, private codes, or custom symbols
    const sym = currencySymbol(code, customCurrencies);
    const formattedNum = num.toLocaleString(locale, {
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    });
    return `${sym} ${formattedNum}`;
  }
}

/**
 * Format converted amount estimate with rate badge indication
 */
export function formatConvertedEstimate(
  originalAmount,
  originalCurrency,
  convertedAmount,
  baseCurrency,
  rateType = null,
  customCurrencies = []
) {
  const origCurr = normalizeCurrency(originalCurrency);
  const baseCurr = normalizeCurrency(baseCurrency);

  const formattedOriginal = formatCurrency(originalAmount, origCurr, null, customCurrencies);

  if (origCurr === baseCurr || convertedAmount === null || convertedAmount === undefined) {
    return {
      formattedOriginal,
      formattedConverted: null,
      isConverted: false,
      rateType: "exact",
    };
  }

  const formattedConverted = formatCurrency(convertedAmount, baseCurr, null, customCurrencies);
  const badgeLabel = rateType === "manual" ? "(Manual rate)" : "";

  return {
    formattedOriginal,
    formattedConverted: `≈ ${formattedConverted} ${badgeLabel}`.trim(),
    isConverted: true,
    rateType: rateType || "live",
  };
}
