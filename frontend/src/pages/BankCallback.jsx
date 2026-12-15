import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { FiAlertTriangle, FiCheckCircle, FiLoader } from "react-icons/fi";
import { completeBankCallback } from "../services/bankApi";
import "../styles/dashboardSources.css";

export default function BankCallback() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [state, setState] = useState({ status: "loading", message: "Verifying bank authorization with provider…" });

  useEffect(() => {
    const token = params.get("state");
    const status = params.get("status") || "cancelled";
    if (!token) {
      setState({ status: "error", message: "Missing authorization state token." });
      return;
    }

    completeBankCallback({
      state: token,
      status,
      consentReference: params.get("consentRef") || undefined,
    })
      .then((res) => {
        if (res.authorized) {
          setState({
            status: "success",
            message: `Bank authorization confirmed (${res.accounts?.length || 0} account(s) linked in ${res.mode} mode). Redirecting to dashboard…`,
          });
          setTimeout(() => navigate("/dashboard?bank=connected", { replace: true }), 1200);
        } else {
          setState({
            status: "cancelled",
            message: "Bank authorization was cancelled. Your bank account remains disconnected.",
          });
        }
      })
      .catch((err) => {
        setState({ status: "error", message: err.message || "Bank authorization callback verification failed." });
      });
  }, [params, navigate]);

  return (
    <main className="bank-consent-screen">
      <section className="bank-consent-shell" aria-live="polite">
        <span className="bank-modal-eyebrow">BANK AUTHORIZATION CALLBACK</span>
        <h1>
          {state.status === "loading" && (
            <>
              <FiLoader className="spin-icon" aria-hidden="true" /> Completing Bank Link
            </>
          )}
          {state.status === "success" && (
            <>
              <FiCheckCircle aria-hidden="true" /> Bank Connected
            </>
          )}
          {(state.status === "cancelled" || state.status === "error") && (
            <>
              <FiAlertTriangle aria-hidden="true" /> Bank Not Connected
            </>
          )}
        </h1>
        <p className="bank-consent-subtitle">{state.message}</p>
        <div className="bank-consent-actions">
          <Link to="/dashboard" className="bank-btn-primary">
            Return to Dashboard
          </Link>
        </div>
      </section>
    </main>
  );
}
