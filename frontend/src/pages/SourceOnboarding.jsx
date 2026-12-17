import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { FiCheck, FiEdit3, FiMail, FiMessageSquare } from "react-icons/fi";
import { SiGooglepay, SiPaytm, SiPhonepe } from "react-icons/si";
import { getSourcePreferences, saveSourcePreferences } from "../services/authApi";
import "../styles/sourceOnboarding.css";

const SOURCES = [
  { id: "gmail", title: "Gmail", description: "Detect recurring payments and subscription confirmations from your emails.", action: "Connect Gmail", Icon: FiMail },
  { id: "sms", title: "Connect SMS", description: "Set up forwarding of transaction SMS messages through your connected Gmail account.", action: "Connect SMS", Icon: FiMessageSquare },
  { id: "manual", title: "Manual", description: "Add services, payment amounts, billing cycles and renewal dates yourself.", action: "Add Subscription", Icon: FiEdit3 },
  { id: "upi_google_pay", title: "Google Pay", description: "Select Google Pay as a preferred transaction source. Partner authorization is not yet available.", action: "PENDING_PARTNER_ACCESS", Icon: SiGooglepay, provider: "google_pay" },
  { id: "upi_phonepe", title: "PhonePe", description: "Select PhonePe as a preferred transaction source. Partner authorization is not yet available.", action: "PENDING_PARTNER_ACCESS", Icon: SiPhonepe, provider: "phonepe" },
  { id: "upi_paytm", title: "Paytm", description: "Select Paytm as a preferred transaction source. Partner authorization is not yet available.", action: "PENDING_PARTNER_ACCESS", Icon: SiPaytm, provider: "paytm" },
];

export default function SourceOnboarding({ managed = false }) {
  const navigate = useNavigate();
  const [selected, setSelected] = useState([]);
  const [loading, setLoading] = useState(managed);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const authenticated = Boolean(localStorage.getItem("token"));

  useEffect(() => {
    if (!authenticated) return;
    getSourcePreferences().then((result) => setSelected(result.sources || [])).catch(() => {}).finally(() => setLoading(false));
  }, []);

  const toggle = (id) => setSelected((current) => current.includes(id) ? current.filter((item) => item !== id) : [...current, id]);
  const saveAndGo = async (sources) => {
    setSaving(true); setError("");
    try {
      if (!authenticated) {
        navigate("/login", { replace: true });
        return;
      }
      await saveSourcePreferences(sources);
      navigate("/dashboard", { replace: true });
    } catch (err) { setError(err.message || "Could not save your choices. Please retry."); }
    finally { setSaving(false); }
  };

  return <main className="source-onboarding-page">
    <header className="source-onboarding-heading"><span className="source-eyebrow">{managed ? "SETTINGS · INTEGRATIONS" : "GETTING STARTED"}</span><h1>Choose Your Subscription Data Sources</h1><p>Select how SubSense AI should detect and track your subscriptions.</p></header>
    {error && <div className="source-error" role="alert">{error}</div>}
    <section className="source-choice-grid" aria-label="Subscription data sources">
      {SOURCES.map(({ id, title, description, action, Icon, provider }) => <button type="button" key={id} className={`source-choice-card ${selected.includes(id) ? "is-selected" : ""}`} onClick={() => toggle(id)} aria-pressed={selected.includes(id)}>
        <span className="source-choice-icon"><Icon /></span><span className="source-choice-check" aria-hidden="true">{selected.includes(id) && <FiCheck />}</span><strong>{title}</strong><span className="source-choice-description">{description}</span><span className={`source-choice-action ${provider ? "source-pending-badge" : ""}`}>{action}</span>
      </button>)}
    </section>
    <p className="upi-selection-note">Selecting a UPI provider stores your preference only. It does not authorize access, connect an account, or start transaction retrieval. Never enter a UPI PIN, app password or OTP here.</p>
    <div className="source-onboarding-actions"><button className="source-primary-button" type="button" disabled={saving || loading} onClick={() => saveAndGo(selected)}>{saving ? "Saving…" : "Continue"}</button><button className="source-secondary-button" type="button" disabled={saving || loading} onClick={() => saveAndGo([])}>Skip for now</button></div>
    {managed && <Link className="source-back-link" to="/settings">Back to Settings</Link>}
    {!managed && <p className="source-later-note">You can change your data sources anytime in Settings.</p>}
  </main>;
}
