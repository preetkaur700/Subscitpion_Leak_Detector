import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { FiCheck, FiEdit3, FiMail, FiMessageSquare } from "react-icons/fi";
import { getSourcePreferences, saveSourcePreferences } from "../services/authApi";
import "../styles/sourceOnboarding.css";

const SOURCES = [
  { id: "gmail", title: "Gmail", description: "Detect recurring payments and subscription confirmations from your emails.", action: "Connect Gmail", Icon: FiMail },
  { id: "sms", title: "SMS", description: "Import transaction and subscription SMS messages or screenshots.", action: "Import SMS", Icon: FiMessageSquare },
  { id: "manual", title: "Manual", description: "Add services, payment amounts, billing cycles and renewal dates yourself.", action: "Add Subscription", Icon: FiEdit3 },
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
      {SOURCES.map(({ id, title, description, action, Icon }) => <button type="button" key={id} className={`source-choice-card ${selected.includes(id) ? "is-selected" : ""}`} onClick={() => toggle(id)} aria-pressed={selected.includes(id)}>
        <span className="source-choice-icon"><Icon /></span><span className="source-choice-check" aria-hidden="true">{selected.includes(id) && <FiCheck />}</span><strong>{title}</strong><span className="source-choice-description">{description}</span><span className="source-choice-action">{action}</span>
      </button>)}
    </section>
    <div className="source-onboarding-actions"><button className="source-primary-button" type="button" disabled={saving || loading} onClick={() => saveAndGo(selected)}>{saving ? "Saving…" : "Continue"}</button><button className="source-secondary-button" type="button" disabled={saving || loading} onClick={() => saveAndGo([])}>Skip for now</button></div>
    {managed && <Link className="source-back-link" to="/settings">Back to Settings</Link>}
    {!managed && <p className="source-later-note">You can change your data sources anytime in Settings.</p>}
  </main>;
}
