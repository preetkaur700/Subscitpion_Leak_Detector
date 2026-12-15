import { useEffect, useState } from "react";
import { FiAlertTriangle, FiCheckCircle, FiLock, FiShield, FiX } from "react-icons/fi";
import { getBankProviders, startBankConnection } from "../../services/bankApi";

export default function BankConsentModal({ isOpen, onClose }) {
  const [providers, setProviders] = useState([]);
  const [eligibilityNote, setEligibilityNote] = useState("");
  const [selectedProvider, setSelectedProvider] = useState("aa_sandbox");
  const [lookbackMonths, setLookbackMonths] = useState(12);
  const [fetchFrequency, setFetchFrequency] = useState("DAILY");
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setLoading(true);
    setError("");
    getBankProviders()
      .then((res) => {
        if (!active) return;
        const list = res.providers || [];
        setProviders(list);
        setEligibilityNote(res.eligibilityNote || "");
        const firstReady = list.find((p) => p.available) || list[0];
        if (firstReady) setSelectedProvider(firstReady.id);
      })
      .catch((err) => {
        if (active) setError(err.message || "Unable to load bank providers.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const chosen = providers.find((p) => p.id === selectedProvider);
  const toDate = new Date().toISOString().slice(0, 10);
  const fromObj = new Date();
  fromObj.setMonth(fromObj.getMonth() - Number(lookbackMonths || 6));
  const fromDate = fromObj.toISOString().slice(0, 10);

  async function handleAuthorize() {
    if (!chosen || !chosen.available) {
      setError(chosen?.availabilityReason || "Selected provider is not configured for live connections.");
      return;
    }
    setSubmitting(true);
    setError("");
    try {
      const result = await startBankConnection({
        provider: chosen.id,
        dataFrom: fromDate,
        dataTo: toDate,
        fetchFrequency,
        consentValidityDays: 90,
        purpose:
          "Identify recurring subscriptions, auto-debits, and billing cycles from customer-authorized transaction data.",
        redirectOrigin: window.location.origin,
      });
      if (result.authorizationUrl) {
        window.location.assign(result.authorizationUrl);
      } else {
        throw new Error("Authorization URL was not returned by provider.");
      }
    } catch (err) {
      setError(err.message || "Unable to initiate bank consent flow.");
      setSubmitting(false);
    }
  }

  return (
    <div className="bank-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="bank-consent-title">
      <div className="bank-modal-card">
        <div className="bank-modal-head">
          <div>
            <span className="bank-modal-eyebrow">RBI ACCOUNT AGGREGATOR CONSENT</span>
            <h3 id="bank-consent-title">Connect Bank Account</h3>
          </div>
          <button type="button" className="bank-modal-close" onClick={onClose} aria-label="Close modal">
            <FiX />
          </button>
        </div>

        <div className="bank-modal-body">
          <div className="bank-consent-section">
            <label htmlFor="bank-provider-select" className="bank-field-label">
              1. Select Authorized Provider
            </label>
            {loading ? (
              <p className="bank-muted-text">Checking provider availability…</p>
            ) : (
              <div className="bank-provider-list">
                {providers.map((p) => (
                  <label
                    key={p.id}
                    className={`bank-provider-option ${selectedProvider === p.id ? "is-active" : ""} ${
                      !p.available ? "is-disabled" : ""
                    }`}
                  >
                    <input
                      type="radio"
                      name="bankProvider"
                      value={p.id}
                      checked={selectedProvider === p.id}
                      onChange={() => {
                        setSelectedProvider(p.id);
                        setError("");
                      }}
                    />
                    <div className="bank-provider-copy">
                      <div className="bank-provider-title">
                        <strong>{p.name}</strong>
                        <span className={`bank-pill ${p.mode === "sandbox" ? "pill-sandbox" : "pill-muted"}`}>
                          {p.available ? (p.mode === "sandbox" ? "Sandbox Mode" : "Configured") : "Not Configured"}
                        </span>
                      </div>
                      <small>{p.regulatoryStatus}</small>
                    </div>
                  </label>
                ))}
              </div>
            )}
            {eligibilityNote && (
              <p className="bank-eligibility-note">
                <FiShield aria-hidden="true" /> <span>{eligibilityNote}</span>
              </p>
            )}
          </div>

          <div className="bank-consent-disclosure">
            <h4>2. What Financial Data Is Accessed &amp; Why</h4>
            <ul>
              <li>
                <FiCheckCircle aria-hidden="true" />
                <span>
                  <strong>Why required:</strong> Detects recurring subscriptions and auto-debits even when email receipts are unavailable.
                </span>
              </li>
              <li>
                <FiCheckCircle aria-hidden="true" />
                <span>
                  <strong>Information accessed:</strong> Masked account number, bank name, account type, transaction date, amount, currency, direction (Debit/Credit), and merchant description.
                </span>
              </li>
              <li>
                <FiCheckCircle aria-hidden="true" />
                <span>
                  <strong>Purpose:</strong> Read-only recurring spend classification and cross-source duplicate verification with Gmail.
                </span>
              </li>
              <li>
                <FiLock aria-hidden="true" />
                <span>
                  <strong>Never requested:</strong> SubSense AI never collects banking passwords, PINs, OTPs, or internet banking logins.
                </span>
              </li>
            </ul>
          </div>

          <div className="bank-consent-grid">
            <div>
              <label htmlFor="bank-lookback" className="bank-field-label">
                Data Period
              </label>
              <select
                id="bank-lookback"
                value={lookbackMonths}
                onChange={(e) => setLookbackMonths(Number(e.target.value))}
                className="bank-select"
              >
                <option value={6}>Last 6 months ({fromDate} → {toDate})</option>
                <option value={12}>Last 12 months ({fromDate} → {toDate})</option>
                <option value={14}>Last 14 months ({fromDate} → {toDate})</option>
              </select>
            </div>
            <div>
              <label htmlFor="bank-frequency" className="bank-field-label">
                Sync Frequency
              </label>
              <select
                id="bank-frequency"
                value={fetchFrequency}
                onChange={(e) => setFetchFrequency(e.target.value)}
                className="bank-select"
              >
                <option value="DAILY">Daily (Read-only consent for 90 days)</option>
                <option value="WEEKLY">Weekly (Read-only consent for 90 days)</option>
                <option value="ONE_TIME">One-Time Fetch</option>
              </select>
            </div>
          </div>

          {error && (
            <div className="bank-error-box" role="alert">
              <FiAlertTriangle aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="bank-modal-foot">
          <button type="button" className="bank-btn-secondary" onClick={onClose} disabled={submitting}>
            Cancel
          </button>
          <button
            type="button"
            className="bank-btn-primary"
            onClick={handleAuthorize}
            disabled={loading || submitting || !chosen?.available}
          >
            {submitting ? "Redirecting to Provider…" : "Continue to Provider Consent"}
          </button>
        </div>
      </div>
    </div>
  );
}
