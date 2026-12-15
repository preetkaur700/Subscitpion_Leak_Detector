import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { FiCheckCircle, FiEdit3, FiMail, FiMessageSquare } from "react-icons/fi";
import AddSubscriptionModal from "../components/dashboard/AddSubscriptionModal";
import { getSourcePreferences } from "../services/authApi";
import { getGmailStatus, startGmailConnection } from "../services/gmailApi";
import { getSmsImports } from "../services/smsApi";
import "../styles/sourceOnboarding.css";

export default function SourceSetup() {
  const navigate = useNavigate();
  const [sources, setSources] = useState([]); const [gmail, setGmail] = useState(false); const [smsCount, setSmsCount] = useState(0);
  const [error, setError] = useState(""); const [busy, setBusy] = useState(false); const [addOpen, setAddOpen] = useState(false);
  useEffect(() => {
    Promise.all([getSourcePreferences(), getGmailStatus().catch(() => null), getSmsImports().catch(() => null)]).then(([prefs, gmailStatus, imports]) => {
      setSources(prefs.sources || []); setGmail(Boolean(gmailStatus?.connected));
      setSmsCount((imports?.imports || imports?.data || []).filter((item) => item.status === "confirmed").length);
    }).catch((err) => setError(err.message || "Unable to load your setup."));
  }, []);
  const connectGmail = async () => { setBusy(true); setError(""); try { const result = await startGmailConnection(); if (result.authorizationUrl) window.location.assign(result.authorizationUrl); else throw new Error("Google authorization could not be started."); } catch (err) { setError(err.message); setBusy(false); } };
  const section = (id, title, Icon, status, children) => <section className="source-setup-card" key={id}><div className="source-setup-card-head"><span className="source-choice-icon"><Icon /></span><div><h2>{title}</h2><p>{status}</p></div></div>{children}</section>;
  return <main className="source-onboarding-page source-setup-page"><header className="source-onboarding-heading"><span className="source-eyebrow">SOURCE SETUP</span><h1>Set Up Your Data Sources</h1><p>Complete any of these steps now, or come back to them from your dashboard.</p></header>
    {error && <div className="source-error" role="alert">{error}</div>}
    <div className="source-setup-list">
      {sources.includes("gmail") && section("gmail", "Gmail", FiMail, gmail ? "Connected" : "Not connected", <><p>Connect your Google account to scan subscription emails. SubSense AI will not connect until you authorize it.</p><button className="source-primary-button" disabled={busy || gmail} onClick={connectGmail}>{busy ? "Opening Google…" : gmail ? <><FiCheckCircle /> Connected</> : "Connect Gmail"}</button></>)}
      {sources.includes("sms") && section("sms", "SMS", FiMessageSquare, smsCount ? `${smsCount} import${smsCount === 1 ? "" : "s"} completed` : "No imports yet", <><p>Paste SMS messages or upload a screenshot, review the extracted details, then choose what to save.</p><Link className="source-primary-button" to="/import-sms">Import SMS</Link></>)}
      {sources.includes("manual") && section("manual", "Manual", FiEdit3, "Available for direct entries", <><p>Add a subscription with its amount, billing cycle and renewal date.</p><button className="source-primary-button" onClick={() => setAddOpen(true)}>Add Subscription</button><Link className="source-secondary-button" to="/subscriptions">Manage subscriptions</Link></>)}
    </div>
    {!sources.length && <p className="source-empty">No sources selected. You can add them from the dashboard at any time.</p>}
    <div className="source-onboarding-actions"><button className="source-primary-button" onClick={() => navigate("/dashboard")}>Go to Dashboard</button><Link className="source-secondary-button" to="/manage-data-sources">Change source selection</Link></div>
    <AddSubscriptionModal isOpen={addOpen} onClose={() => setAddOpen(false)} onSuccess={() => setAddOpen(false)} />
  </main>;
}
