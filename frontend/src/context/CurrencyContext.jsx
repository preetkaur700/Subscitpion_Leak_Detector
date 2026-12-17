import { createContext, useContext, useState, useEffect, useRef, useCallback } from "react";
import {
  SUPPORTED_BASE_CURRENCIES,
  normalizeCurrency,
  formatCurrency,
  formatConvertedEstimate,
  currencySymbol,
  currencyPrecision,
} from "../utils/currency";
import {
  getCurrencies,
  updateBaseCurrency,
  getExchangeRates,
  addCustomCurrency,
  updateCustomCurrency,
  deleteCustomCurrency,
} from "../services/dashboardApi";

const CurrencyContext = createContext(null);

export function CurrencyProvider({ children }) {
  const [baseCurrency, setBaseCurrencyState] = useState(() => {
    try {
      return normalizeCurrency(localStorage.getItem("subsense-base-currency") || "INR");
    } catch {
      return "INR";
    }
  });

  const [currencies, setCurrencies] = useState({
    default_currencies: SUPPORTED_BASE_CURRENCIES,
    custom_currencies: [],
    available_iso_currencies: [],
  });

  const [rates, setRates] = useState({});
  const [ratesMetadata, setRatesMetadata] = useState({
    rate_date: null,
    source: null,
    is_stale: false,
    stale_warning: null,
    rate_types: {},
  });
  const [ratesLoading, setRatesLoading] = useState(false);
  const [error, setError] = useState(null);

  // In-memory cache for exchange rates by base currency
  const ratesCacheRef = useRef({});
  // Sequence counter to prevent race conditions during rapid currency changes
  const requestSeqRef = useRef(0);

  // Load available currencies list (standard + custom)
  const refreshCurrenciesList = useCallback(async () => {
    try {
      const data = await getCurrencies();
      if (data && data.success) {
        setCurrencies({
          default_currencies: data.default_currencies || SUPPORTED_BASE_CURRENCIES,
          custom_currencies: data.custom_currencies || [],
          available_iso_currencies: data.available_iso_currencies || [],
        });
      }
    } catch (err) {
      console.warn("[CurrencyContext] Failed to load currencies list:", err.message);
    }
  }, []);

  useEffect(() => {
    refreshCurrenciesList();
  }, [refreshCurrenciesList]);

  // Load or fetch exchange rates for a given base currency
  const loadRatesForBase = useCallback(async (currencyCode, forceRefresh = false) => {
    const code = normalizeCurrency(currencyCode);
    const seq = ++requestSeqRef.current;

    // Check in-memory cache first if not forcing refresh
    if (!forceRefresh && ratesCacheRef.current[code]) {
      const cached = ratesCacheRef.current[code];
      setRates(cached.rates);
      setRatesMetadata(cached.metadata);
      setRatesLoading(false);
      return cached;
    }

    setRatesLoading(true);
    setError(null);

    try {
      const res = await getExchangeRates(code);

      // Guard against stale response if user rapidly switched currencies
      if (seq !== requestSeqRef.current) {
        return null;
      }

      if (res && res.success && res.rates) {
        const metadata = {
          rate_date: res.rate_date,
          source: res.source,
          is_stale: Boolean(res.is_stale),
          stale_warning: res.stale_warning || null,
          rate_types: res.rate_types || {},
        };

        ratesCacheRef.current[code] = {
          rates: res.rates,
          metadata,
        };

        setRates(res.rates);
        setRatesMetadata(metadata);
        setRatesLoading(false);
        return { rates: res.rates, metadata };
      } else {
        throw new Error(res?.message || "Exchange rates unavailable");
      }
    } catch (err) {
      if (seq === requestSeqRef.current) {
        console.warn(`[CurrencyContext] Failed to fetch rates for ${code}:`, err.message);
        setError(err.message || "Failed to load exchange rates.");
        setRatesLoading(false);
      }
      return null;
    }
  }, []);

  // Fetch rates on initial mount and when baseCurrency changes
  useEffect(() => {
    loadRatesForBase(baseCurrency);
  }, [baseCurrency, loadRatesForBase]);

  // Listen to global custom events for currency changes from legacy components
  useEffect(() => {
    const onCurrencyEvent = (e) => {
      const newCurr = normalizeCurrency(e.detail);
      if (newCurr && newCurr !== baseCurrency) {
        setBaseCurrencyState(newCurr);
        try {
          localStorage.setItem("subsense-base-currency", newCurr);
        } catch {}
      }
    };
    window.addEventListener("subsense-currency-changed", onCurrencyEvent);
    return () => window.removeEventListener("subsense-currency-changed", onCurrencyEvent);
  }, [baseCurrency]);

  /**
   * Change base currency immediately without reloading the page
   */
  const changeCurrency = useCallback(
    async (newCurrency) => {
      const normalized = normalizeCurrency(newCurrency);
      if (!normalized) return;

      const previous = baseCurrency;

      // 1. Immediately update React state and local storage
      setBaseCurrencyState(normalized);
      try {
        localStorage.setItem("subsense-base-currency", normalized);
      } catch {}

      // 2. Dispatch custom event for any listeners
      window.dispatchEvent(
        new CustomEvent("subsense-currency-changed", { detail: normalized })
      );

      // 3. Immediately use cached rates if available
      if (ratesCacheRef.current[normalized]) {
        setRates(ratesCacheRef.current[normalized].rates);
        setRatesMetadata(ratesCacheRef.current[normalized].metadata);
      } else {
        // Fetch rates asynchronously in background without unmounting page
        loadRatesForBase(normalized);
      }

      // 4. Persist to backend user settings asynchronously
      try {
        await updateBaseCurrency(normalized);
      } catch (err) {
        console.error("[CurrencyContext] Failed to save currency preference to backend:", err);
        setError(`Failed to save currency preference: ${err.message}`);
        // Do not falsely claim it was saved; revert state if critical
      }
    },
    [baseCurrency, loadRatesForBase]
  );

  /**
   * Convert an amount from fromCurrency to current baseCurrency
   */
  const convert = useCallback(
    (amount, fromCurrency) => {
      const num = Number(amount);
      if (isNaN(num)) return null;

      const from = normalizeCurrency(fromCurrency);
      const to = baseCurrency;

      if (from === to) return num;

      if (!rates || Object.keys(rates).length === 0) return null;

      const rateFrom = Number(rates[from]);
      const rateTo = Number(rates[to]);

      let rate = null;
      if (rateFrom === 1 && !isNaN(rateTo) && rateTo > 0) {
        rate = rateTo;
      } else if (rateTo === 1 && !isNaN(rateFrom) && rateFrom > 0) {
        rate = 1.0 / rateFrom;
      } else if (!isNaN(rateFrom) && !isNaN(rateTo) && rateFrom > 0 && rateTo > 0) {
        rate = rateTo / rateFrom;
      }

      if (!rate || isNaN(rate) || rate <= 0) return null;

      const precision = currencyPrecision(to, currencies.custom_currencies);
      const factor = Math.pow(10, precision);
      return Math.round((num * rate + Number.EPSILON) * factor) / factor;
    },
    [baseCurrency, rates, currencies.custom_currencies]
  );

  /**
   * Format an amount in the specified currency or default to current baseCurrency
   */
  const format = useCallback(
    (amount, currency = null) => {
      const code = currency ? normalizeCurrency(currency) : baseCurrency;
      return formatCurrency(amount, code, null, currencies.custom_currencies);
    },
    [baseCurrency, currencies.custom_currencies]
  );

  /**
   * Format converted estimate with rate badges (e.g. manual rate)
   */
  const formatEstimate = useCallback(
    (originalAmount, originalCurrency) => {
      const orig = normalizeCurrency(originalCurrency);
      if (orig === baseCurrency) {
        return {
          formattedOriginal: formatCurrency(originalAmount, orig, null, currencies.custom_currencies),
          formattedConverted: null,
          isConverted: false,
        };
      }

      const convertedVal = convert(originalAmount, orig);
      const rateType = ratesMetadata.rate_types?.[orig] || "live";
      return formatConvertedEstimate(
        originalAmount,
        orig,
        convertedVal,
        baseCurrency,
        rateType,
        currencies.custom_currencies
      );
    },
    [baseCurrency, convert, ratesMetadata.rate_types, currencies.custom_currencies]
  );

  /**
   * Add a custom currency
   */
  const handleAddCustomCurrency = useCallback(
    async (currencyData) => {
      const res = await addCustomCurrency(currencyData);
      await refreshCurrenciesList();
      // Invalidate rates cache so new currency rate is loaded
      ratesCacheRef.current = {};
      await loadRatesForBase(baseCurrency, true);
      return res;
    },
    [baseCurrency, refreshCurrenciesList, loadRatesForBase]
  );

  /**
   * Update a custom currency
   */
  const handleUpdateCustomCurrency = useCallback(
    async (id, currencyData) => {
      const res = await updateCustomCurrency(id, currencyData);
      await refreshCurrenciesList();
      ratesCacheRef.current = {};
      await loadRatesForBase(baseCurrency, true);
      return res;
    },
    [baseCurrency, refreshCurrenciesList, loadRatesForBase]
  );

  /**
   * Delete a custom currency
   */
  const handleDeleteCustomCurrency = useCallback(
    async (id) => {
      const res = await deleteCustomCurrency(id);
      if (res?.reverted_base_currency) {
        setBaseCurrencyState(res.reverted_base_currency);
        try {
          localStorage.setItem("subsense-base-currency", res.reverted_base_currency);
        } catch {}
      }
      await refreshCurrenciesList();
      ratesCacheRef.current = {};
      await loadRatesForBase(res?.reverted_base_currency || baseCurrency, true);
      return res;
    },
    [baseCurrency, refreshCurrenciesList, loadRatesForBase]
  );

  const value = {
    baseCurrency,
    changeCurrency,
    currencies,
    rates,
    ratesMetadata,
    ratesLoading,
    error,
    refreshCurrencies: refreshCurrenciesList,
    refreshRates: () => loadRatesForBase(baseCurrency, true),
    convert,
    format,
    formatEstimate,
    addCustomCurrency: handleAddCustomCurrency,
    updateCustomCurrency: handleUpdateCustomCurrency,
    deleteCustomCurrency: handleDeleteCustomCurrency,
    getSymbol: (code) => currencySymbol(code || baseCurrency, currencies.custom_currencies),
    getPrecision: (code) => currencyPrecision(code || baseCurrency, currencies.custom_currencies),
  };

  return <CurrencyContext.Provider value={value}>{children}</CurrencyContext.Provider>;
}

export function useCurrency() {
  const context = useContext(CurrencyContext);
  if (!context) {
    throw new Error("useCurrency must be used within a CurrencyProvider");
  }
  return context;
}

export default CurrencyContext;
