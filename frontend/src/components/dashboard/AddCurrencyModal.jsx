import { useState, useEffect, useRef } from "react";
import { FaTimes, FaCheckCircle, FaExclamationTriangle, FaCoins, FaInfoCircle } from "react-icons/fa";
import { useCurrency } from "../../context/CurrencyContext";
import { checkCurrencySupport } from "../../services/dashboardApi";
import { normalizeCurrency } from "../../utils/currency";

export default function AddCurrencyModal({ isOpen, onClose, onAdded }) {
  const { currencies, addCurrency, baseCurrency } = useCurrency();

  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [symbol, setSymbol] = useState("");
  const [precision, setPrecision] = useState(2);
  const [isCustom, setIsCustom] = useState(false);
  const [manualRate, setManualRate] = useState("");
  
  // Support check state
  const [checkingSupport, setCheckingSupport] = useState(false);
  const [supportInfo, setSupportInfo] = useState(null);
  const [userEditedName, setUserEditedName] = useState(false);
  const [userEditedSymbol, setUserEditedSymbol] = useState(false);

  // Form submission state
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [successMsg, setSuccessMsg] = useState(null);

  const debounceTimerRef = useRef(null);

  // Reset form when opened
  useEffect(() => {
    if (isOpen) {
      setCode("");
      setName("");
      setSymbol("");
      setPrecision(2);
      setIsCustom(false);
      setManualRate("");
      setSupportInfo(null);
      setError(null);
      setSuccessMsg(null);
      setUserEditedName(false);
      setUserEditedSymbol(false);
    }
  }, [isOpen]);

  // Handle Escape key to close modal
  useEffect(() => {
    function handleKeyDown(e) {
      if (e.key === "Escape" && isOpen) {
        onClose();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  // Check currency support when code changes
  useEffect(() => {
    const cleanCode = normalizeCurrency(code);
    if (!cleanCode || cleanCode.length < 2) {
      setSupportInfo(null);
      return;
    }

    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    debounceTimerRef.current = setTimeout(async () => {
      setCheckingSupport(true);
      try {
        const res = await checkCurrencySupport(cleanCode);
        if (res && res.success) {
          setSupportInfo(res);
          // Autofill standard metadata if user hasn't typed their own
          if (!userEditedName && res.name) {
            setName(res.name);
          }
          if (!userEditedSymbol && res.symbol) {
            setSymbol(res.symbol);
          }
          if (res.precision !== undefined && res.precision !== null) {
            setPrecision(res.precision);
          }
          if (res.is_supported) {
            setIsCustom(false);
          }
        }
      } catch (err) {
        console.warn("[AddCurrencyModal] checkCurrencySupport failed:", err);
      } finally {
        setCheckingSupport(false);
      }
    }, 350);

    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, [code, userEditedName, userEditedSymbol]);

  if (!isOpen) return null;

  async function handleSubmit(e) {
    e.preventDefault();
    setError(null);
    setSuccessMsg(null);

    const cleanCode = normalizeCurrency(code);
    if (!cleanCode || cleanCode.length < 2 || cleanCode.length > 10) {
      setError("Currency code must be 2 to 10 alphanumeric characters (e.g. AED, SEK, TOKENS).");
      return;
    }

    if (!/^[A-Z0-9]{2,10}$/.test(cleanCode)) {
      setError("Currency code can only contain letters and numbers.");
      return;
    }

    // Check duplicate in default currencies
    const isDefault = (currencies.default_currencies || []).some(
      (c) => normalizeCurrency(c.code) === cleanCode
    );
    if (isDefault) {
      setError(`Currency "${cleanCode}" is already in the standard currencies list.`);
      return;
    }

    // Check duplicate in existing custom currencies
    const isCustomExists = (currencies.custom_currencies || []).some(
      (c) => normalizeCurrency(c.code) === cleanCode
    );
    if (isCustomExists) {
      setError(`You have already added "${cleanCode}".`);
      return;
    }

    if (!name.trim()) {
      setError("Please provide a currency name.");
      return;
    }

    if (!symbol.trim()) {
      setError("Please provide a currency symbol.");
      return;
    }

    let parsedManualRate = null;
    if (manualRate !== "" && manualRate !== null && manualRate !== undefined) {
      const parsed = parseFloat(manualRate);
      if (isNaN(parsed) || parsed <= 0) {
        setError("Manual exchange rate must be a positive number.");
        return;
      }
      parsedManualRate = parsed;
    }

    setSubmitting(true);
    try {
      const payload = {
        code: cleanCode,
        name: name.trim(),
        symbol: symbol.trim(),
        precision: parseInt(precision, 10) || 2,
        is_custom: Boolean(isCustom || (supportInfo && !supportInfo.is_supported)),
        manual_exchange_rate: parsedManualRate,
      };

      const result = await addCurrency(payload);
      if (result && result.success) {
        setSuccessMsg(`Currency ${cleanCode} added successfully!`);
        setTimeout(() => {
          if (onAdded) onAdded(cleanCode);
          onClose();
        }, 600);
      } else {
        setError(result?.message || "Failed to add currency. Please check your inputs.");
      }
    } catch (err) {
      setError(err?.response?.data?.message || err.message || "Failed to add currency.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="fx-modal-overlay" onClick={onClose} role="dialog" aria-modal="true">
      <div
        className="fx-modal-card"
        onClick={(e) => e.stopPropagation()}
        role="document"
      >
        {/* Modal Header */}
        <div className="fx-modal-header">
          <div className="fx-modal-title-row">
            <div className="fx-modal-icon-wrap">
              <FaCoins className="fx-modal-icon" />
            </div>
            <div>
              <h3 className="fx-modal-title">Add Currency</h3>
              <p className="fx-modal-subtitle">
                Add an unlisted world currency or define your own custom unit
              </p>
            </div>
          </div>
          <button
            type="button"
            className="fx-modal-close-btn"
            onClick={onClose}
            aria-label="Close modal"
          >
            <FaTimes />
          </button>
        </div>

        {/* Modal Body */}
        <form onSubmit={handleSubmit} className="fx-modal-form">
          {error && (
            <div className="fx-alert fx-alert-error" role="alert">
              <FaExclamationTriangle className="fx-alert-icon" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div className="fx-alert fx-alert-success" role="status">
              <FaCheckCircle className="fx-alert-icon" />
              <span>{successMsg}</span>
            </div>
          )}

          {/* Currency Code */}
          <div className="fx-form-group">
            <label htmlFor="currency-code" className="fx-form-label">
              Currency Code <span className="fx-required">*</span>
            </label>
            <input
              id="currency-code"
              type="text"
              maxLength={10}
              placeholder="e.g. AED, SEK, SGD, POINTS"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
              className="fx-form-input fx-code-input"
              required
              autoFocus
            />
            <span className="fx-form-hint">
              2–10 letters/numbers (ISO code or custom token symbol)
            </span>
          </div>

          {/* Provider Support Status Card */}
          {checkingSupport && (
            <div className="fx-status-card fx-status-loading">
              <span className="fx-spinner-sm"></span>
              <span>Checking exchange-rate provider support for {normalizeCurrency(code)}...</span>
            </div>
          )}

          {!checkingSupport && supportInfo && (
            <div
              className={`fx-status-card ${
                supportInfo.is_supported ? "fx-status-supported" : "fx-status-unsupported"
              }`}
            >
              {supportInfo.is_supported ? (
                <>
                  <FaCheckCircle className="fx-status-icon success" />
                  <div className="fx-status-content">
                    <strong>Case A: Supported World Currency</strong>
                    <p>
                      Live FX conversion supported via open.er-api.com. Rates will update automatically.
                    </p>
                  </div>
                </>
              ) : (
                <>
                  <FaInfoCircle className="fx-status-icon warning" />
                  <div className="fx-status-content">
                    <strong>Case B/C: Unsupported by Live Provider</strong>
                    <p>
                      Live conversion is unavailable for this code. You can enter an optional manual rate below or track original amounts.
                    </p>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Currency Name & Symbol */}
          <div className="fx-form-row">
            <div className="fx-form-group fx-form-col">
              <label htmlFor="currency-name" className="fx-form-label">
                Currency Name <span className="fx-required">*</span>
              </label>
              <input
                id="currency-name"
                type="text"
                maxLength={60}
                placeholder="e.g. UAE Dirham, Reward Points"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setUserEditedName(true);
                }}
                className="fx-form-input"
                required
              />
            </div>
            <div className="fx-form-group fx-form-col-sm">
              <label htmlFor="currency-symbol" className="fx-form-label">
                Symbol <span className="fx-required">*</span>
              </label>
              <input
                id="currency-symbol"
                type="text"
                maxLength={8}
                placeholder="e.g. د.إ, kr, pts"
                value={symbol}
                onChange={(e) => {
                  setSymbol(e.target.value);
                  setUserEditedSymbol(true);
                }}
                className="fx-form-input"
                required
              />
            </div>
          </div>

          {/* Precision & Currency Type */}
          <div className="fx-form-row">
            <div className="fx-form-group fx-form-col">
              <label htmlFor="currency-precision" className="fx-form-label">
                Decimal Precision
              </label>
              <select
                id="currency-precision"
                value={precision}
                onChange={(e) => setPrecision(Number(e.target.value))}
                className="fx-form-select"
              >
                <option value={0}>0 decimals (e.g. JPY, KRW, integer points)</option>
                <option value={2}>2 decimals (standard — USD, EUR, INR)</option>
                <option value={3}>3 decimals (e.g. KWD, BHD)</option>
                <option value={4}>4 decimals (e.g. high-precision tokens)</option>
              </select>
            </div>

            <div className="fx-form-group fx-form-col">
              <label htmlFor="currency-type" className="fx-form-label">
                Currency Classification
              </label>
              <select
                id="currency-type"
                value={isCustom ? "custom" : "iso"}
                onChange={(e) => setIsCustom(e.target.value === "custom")}
                className="fx-form-select"
              >
                <option value="iso">Official ISO Currency</option>
                <option value="custom">Custom Unit / Internal Token</option>
              </select>
            </div>
          </div>

          {/* Manual Exchange Rate */}
          <div className="fx-form-group fx-manual-rate-section">
            <label htmlFor="manual-rate" className="fx-form-label">
              Manual Exchange Rate (Optional)
            </label>
            <div className="fx-rate-input-wrap">
              <span className="fx-rate-prefix">1 {normalizeCurrency(code) || "UNIT"} =</span>
              <input
                id="manual-rate"
                type="number"
                step="0.00000001"
                min="0.00000001"
                placeholder={
                  supportInfo?.is_supported
                    ? "Not required (using live rate)"
                    : `Rate in ${baseCurrency} (e.g. 1.25)`
                }
                value={manualRate}
                onChange={(e) => setManualRate(e.target.value)}
                className="fx-form-input fx-rate-input"
                disabled={Boolean(supportInfo?.is_supported && !isCustom)}
              />
              <span className="fx-rate-suffix">{baseCurrency}</span>
            </div>
            <span className="fx-form-hint">
              {supportInfo?.is_supported && !isCustom
                ? "Live rates are automatically fetched for this currency. Manual rate is disabled."
                : `Used to convert ${normalizeCurrency(code) || "this currency"} into your base currency (${baseCurrency}) for analytics.`}
            </span>
          </div>

          {/* Action Buttons */}
          <div className="fx-modal-actions">
            <button
              type="button"
              className="fx-btn fx-btn-secondary"
              onClick={onClose}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="fx-btn fx-btn-primary"
              disabled={submitting || !code.trim() || !name.trim() || !symbol.trim()}
            >
              {submitting ? (
                <>
                  <span className="fx-spinner-sm"></span> Saving...
                </>
              ) : (
                "Add Currency"
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
