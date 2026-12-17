import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { FiCheckCircle, FiEdit3, FiMail, FiMessageSquare } from "react-icons/fi";
import AddSubscriptionModal from "../components/dashboard/AddSubscriptionModal";
import SmsForwardingWizard from "../components/onboarding/SmsForwardingWizard";
import { getSourcePreferences } from "../services/authApi";
import { getGmailStatus, startGmailConnection } from "../services/gmailApi";
import { getSmsImports } from "../services/smsApi";
import { getSmsForwardingStatus } from "../services/smsForwardingApi";
import { SiGooglepay, SiPaytm, SiPhonepe } from "react-icons/si";
import { getSelectedUpiStatuses } from "../services/upiApi";
import { getUpiAuthorizationState, isUpiSyncUnavailable, UPI_SOURCE_PROVIDERS } from "../services/upiApiContract";
import "../styles/sourceOnboarding.css";

export default function SourceSetup() {
  const navigate = useNavigate();
  const [sources, setSources] = useState([]); const [gmail, setGmail] = useState(false); const [smsCount, setSmsCount] = useState(0);
  const [error, setError] = useState(""); const [busy, setBusy] = useState(false); const [addOpen, setAddOpen] = useState(false);
  const [upiStatuses, setUpiStatuses] = useState([]); const [upiStatusError, setUpiStatusError] = useState(""); const [upiStatusLoading, setUpiStatusLoading] = useState(false);
  const [smsForwardingStatus, setSmsForwardingStatus] = useState(null); const [smsWizardOpen, setSmsWizardOpen] = useState(false);
  useEffect(() => {
    let active = true;
    const loadSources = async () => {
      const [prefsResult, gmailResult, importsResult, smsStatusResult] = await Promise.allSettled([
        getSourcePreferences(), getGmailStatus(), getSmsImports(), getSmsForwardingStatus(),
      ]);
      if (prefsResult.status === "rejected") {
        if (active) setError(prefsResult.reason?.message || "Unable to load your setup.");
        return;
      }
      const selected = prefsResult.value.sources || [];
      if (active) {
        setSources(selected);
        setGmail(gmailResult.status === "fulfilled" && Boolean(gmailResult.value?.connected));
        if (smsStatusResult.status === "fulfilled") setSmsForwardingStatus(smsStatusResult.value);
        const imports = importsResult.status === "fulfilled" ? importsResult.value : null;
        setSmsCount((imports?.imports || imports?.data || []).filter((item) => item.status === "confirmed").length);
      }
      if (active && selected.some((source) => UPI_SOURCE_PROVIDERS[source])) setUpiStatusLoading(true);
      try {
        const statuses = await getSelectedUpiStatuses(selected);
        if (active) setUpiStatuses(statuses);
      } catch (statusError) {
        if (active) setUpiStatusError(statusError.message || "Unable to load UPI provider status.");
      } finally {
        if (active) setUpiStatusLoading(false);
      }
    };
    loadSources();
    return () => { active = false; };
  }, []);
  const connectGmail = async () => { setBusy(true); setError(""); try { const result = await startGmailConnection(); if (result.authorizationUrl) window.location.assign(result.authorizationUrl); else throw new Error("Google authorization could not be started."); } catch (err) { setError(err.message); setBusy(false); } };
  const section = (id, title, Icon, status, children) => <section className="source-setup-card" key={id}><div className="source-setup-card-head"><span className="source-choice-icon"><Icon /></span><div><h2>{title}</h2><p>{status}</p></div></div>{children}</section>;
  const upiIconBySource = { upi_google_pay: SiGooglepay, upi_phonepe: SiPhonepe, upi_paytm: SiPaytm };
  const authorizationLabels = { authorization_pending: "Authorization pending", connected: "Connected", revoked: "Revoked", status_unavailable: "Status unavailable", not_connected: "Not connected" };
  const upiCards = sources.filter((source) => UPI_SOURCE_PROVIDERS[source]).map((source) => {
    const descriptor = UPI_SOURCE_PROVIDERS[source];
    const item = upiStatuses.find((entry) => entry.provider?.id === descriptor.id);
    const statusUnavailableError = item?.error || upiStatusError || (!item && !upiStatusLoading ? new Error("Provider status was not returned.") : null);
    const authorizationState = getUpiAuthorizationState(item?.connection, statusUnavailableError);
    const syncUnavailable = isUpiSyncUnavailable(item?.provider);
    const statusLabel = authorizationLabels[authorizationState];
    const Icon = upiIconBySource[source];
    return section(source, item?.provider?.name || descriptor.name, Icon, statusLabel, <>
      <p>This provider is selected. Authorization and transaction sync availability are reported by the backend.</p>
      <div className="upi-setup-statuses">
        <span className="source-selected-badge">Selected</span>
        <span className={`source-pending-badge upi-status-${authorizationState}`}>{statusLabel}</span>
        {syncUnavailable === true && <span className="source-pending-badge">Sync unavailable</span>}
        {syncUnavailable === null && <span className="source-pending-badge">Sync status unavailable</span>}
      </div>
      {upiStatusLoading && !item && <p>Checking provider status…</p>}
      {statusUnavailableError && !upiStatusLoading && <p className="upi-status-error" role="status">{item?.error?.message || upiStatusError || statusUnavailableError.message}</p>}
    </>);
  });
  return <main className="source-onboarding-page source-setup-page"><header className="source-onboarding-heading"><span className="source-eyebrow">SOURCE SETUP</span><h1>Set Up Your Data Sources</h1><p>Complete any of these steps now, or come back to them from your dashboard.</p></header>
    {error && <div className="source-error" role="alert">{error}</div>}
    <div className="source-setup-list">
      {sources.includes("gmail") && section("gmail", "Gmail", FiMail, gmail ? "Connected" : "Not connected", <><p>Connect your Google account to scan subscription emails. SubSense AI will not connect until you authorize it.</p><button className="source-primary-button" disabled={busy || gmail} onClick={connectGmail}>{busy ? "Opening Google…" : gmail ? <><FiCheckCircle /> Connected</> : "Connect Gmail"}</button></>)}
      {sources.includes("sms") && section("sms", "Connect SMS", FiMessageSquare, smsForwardingStatus?.status === "connected" ? "Connected" : smsForwardingStatus?.status === "setup_in_progress" ? "Setup In Progress" : "Not Connected", <><p>Set up transaction message forwarding to your connected Gmail inbox. SubSense AI cannot directly read your phone’s SMS inbox.</p><button className="source-primary-button" type="button" onClick={() => setSmsWizardOpen(true)}>Connect SMS</button><Link className="source-secondary-button" to="/import-sms">Manual SMS import ({smsCount} processed)</Link></>)}
      {sources.includes("manual") && section("manual", "Manual", FiEdit3, "Available for direct entries", <><p>Add a subscription with its amount, billing cycle and renewal date.</p><button className="source-primary-button" onClick={() => setAddOpen(true)}>Add Subscription</button><Link className="source-secondary-button" to="/subscriptions">Manage subscriptions</Link></>)}
      {upiCards}
    </div>
    {!sources.length && <p className="source-empty">No sources selected. You can add them from the dashboard at any time.</p>}
    <div className="source-onboarding-actions"><button className="source-primary-button" onClick={() => navigate("/dashboard")}>Go to Dashboard</button><Link className="source-secondary-button" to="/manage-data-sources">Change source selection</Link></div>
    <AddSubscriptionModal isOpen={addOpen} onClose={() => setAddOpen(false)} onSuccess={() => setAddOpen(false)} />
    <SmsForwardingWizard isOpen={smsWizardOpen} onClose={() => setSmsWizardOpen(false)} onChanged={(nextStatus) => setSmsForwardingStatus(nextStatus)} />
  </main>;
}
