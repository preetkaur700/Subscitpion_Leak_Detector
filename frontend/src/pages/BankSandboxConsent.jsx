import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { FiCheckCircle, FiLock, FiShield, FiXCircle } from "react-icons/fi";
import "../styles/dashboardSources.css";

export default function BankSandboxConsent() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);

  const stateToken = params.get("state") || "";
  const consentRef = params.get("consentRef") || "sandbox-consent";
  const provider = params.get("provider") || "aa_sandbox";

  function handleDecision(status) {
    setBusy(true);
    const next = new URLSearchParams({
      state: stateToken,
      status,
      consentRef,
      provider,
    });
    navigate(`/bank/callback?${next.toString()}`, { replace: true });
  }

  return (
    <main className="bank-consent-screen">
      <section className="bank-consent-shell" aria-label="Sandbox Account Aggregator Authorization">
        <span className="bank-modal-eyebrow">RBI ACCOUNT AGGREGATOR · SANDBOX SIMULATOR</span>
        <h1>Review Bank Consent Request</h1>
        <p className="bank-consent-subtitle">
          Simulated AA consent screen for Milestone 1 verification. No live bank credentials, OTPs, or PINs are
          collected.
        </p>

        <div className="bank-consent-disclosure">
          <p>
            <strong>Provider:</strong> {provider}
          </p>
          <p>
            <strong>Consent Reference:</strong> {consentRef}
          </p>
          <ul>
            <li>
              <FiShield aria-hidden="true" />
              <span>Accounts requested: Sandbox Savings (XXXX0141) and Sandbox Current (XXXX0188)</span>
            </li>
            <li>
              <FiCheckCircle aria-hidden="true" />
              <span>Data shared: Normalized date, merchant description, amount, currency, and debit/credit type</span>
            </li>
            <li>
              <FiLock aria-hidden="true" />
              <span>Revocable anytime from SubSense AI → Connect Data Sources</span>
            </li>
          </ul>
        </div>

        {!stateToken ? (
          <div className="bank-error-box" role="alert">
            Missing authorization state parameter. Return to the dashboard and restart bank connection.
          </div>
        ) : null}

        <div className="bank-consent-actions">
          <button
            type="button"
            className="bank-btn-secondary"
            disabled={busy || !stateToken}
            onClick={() => handleDecision("cancelled")}
          >
            <FiXCircle aria-hidden="true" /> Cancel Authorization
          </button>
          <button
            type="button"
            className="bank-btn-primary"
            disabled={busy || !stateToken}
            onClick={() => handleDecision("approved")}
          >
            <FiCheckCircle aria-hidden="true" /> Approve Sandbox Consent
          </button>
        </div>
      </section>
    </main>
  );
}
