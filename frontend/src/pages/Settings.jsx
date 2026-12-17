import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useOutletContext, useSearchParams } from "react-router-dom";
import {
  FaCheckCircle,
  FaClock,
  FaEnvelope,
  FaExclamationTriangle,
  FaPalette,
  FaSyncAlt,
  FaCreditCard,
  FaGooglePlay,
  FaApple,
  FaLink,
  FaTimes,
  FaLayerGroup,
  FaPlus,
} from "react-icons/fa";
import { FcGoogle } from "react-icons/fc";
import { SiGmail } from "react-icons/si";
import PageHeader from "../components/dashboard/PageHeader";
import { FiMoon, FiSun, FiMessageSquare } from "react-icons/fi";
import { FiChevronDown, FiSettings } from "react-icons/fi";
import { LuUserRound, LuCable, LuSlidersHorizontal, LuSettings, LuGlobe } from "react-icons/lu";
import { LuShieldCheck, LuMonitorSmartphone, LuKeyRound, LuLogOut, LuClock3, LuCircleCheck, LuCircleX, LuCircleHelp, LuDownload } from "react-icons/lu";
import {
  disconnectGmail,
  getGmailStatus,
  selectGmailAccount,
  startGmailConnection,
  syncGmailSubscriptions,
} from "../services/gmailApi";
import {
  getSourceStatuses,
  syncSource,
  disconnectSource as disconnectSubscriptionSource,
} from "../services/subscriptionService";
import {
  updateProfile,
  deleteScannedData,
  deleteAccount,
  getAccountSecurity,
  getActiveSessions,
  revokeSession,
  logoutAllSessions,
  logoutUser,
} from "../services/authApi";
import AddCurrencyModal from "../components/dashboard/AddCurrencyModal";
import AddSubscriptionModal from "../components/dashboard/AddSubscriptionModal";
import SmsForwardingWizard from "../components/onboarding/SmsForwardingWizard";
import CurrencySelector from "../components/dashboard/CurrencySelector";
import NotificationBell from "../components/dashboard/NotificationBell";
import { getDashboard } from "../services/dashboardApi";
import { getSubscriptions } from "../services/subscriptionService";
import { getSmsForwardingStatus } from "../services/smsForwardingApi";
import { SUPPORTED_BASE_CURRENCIES, normalizeCurrency } from "../utils/currency";
import { useCurrency } from "../context/CurrencyContext";
import { useTheme } from "../context/ThemeContext";
import "../styles/settings.css";

function time(value) {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime())
    ? date.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" })
    : "Never synced";
}

function formatNextSync(value, isConnected) {
  if (!isConnected) return "Disconnected";
  if (!value) return "Scheduled (every cycle)";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Scheduled (every cycle)";

  const diffMs = date.getTime() - Date.now();
  const diffMinutes = Math.round(diffMs / 60000);

  if (diffMinutes <= 0) {
    return "Due shortly (within minutes)";
  }
  if (diffMinutes < 60) {
    return `In ~${diffMinutes} min (${date.toLocaleTimeString("en-IN", {
      hour: "2-digit",
      minute: "2-digit",
    })})`;
  }
  return date.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

function formatAccountDate(value) {
  if (!value) return "Not available";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Not available"
    : date.toLocaleDateString("en-IN", { year: "numeric", month: "long", day: "numeric" });
}

function formatAccountTimestamp(value) {
  if (!value) return "Not available";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Not available"
    : date.toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" });
}

function describeSession(session) {
  const agent = String(session?.device_name || "");
  const browser = /edg\//i.test(agent) ? "Microsoft Edge"
    : /opr\//i.test(agent) ? "Opera"
    : /firefox\//i.test(agent) ? "Firefox"
    : /chrome\//i.test(agent) ? "Chrome"
    : /safari\//i.test(agent) ? "Safari"
    : "Browser unavailable";
  const operatingSystem = /windows/i.test(agent) ? "Windows"
    : /android/i.test(agent) ? "Android"
    : /iphone|ipad|ipod/i.test(agent) ? "iOS"
    : /mac os|macintosh/i.test(agent) ? "macOS"
    : /linux/i.test(agent) ? "Linux"
    : "Operating system unavailable";
  const isMobile = /mobile|android|iphone|ipad|ipod/i.test(agent);
  const device = !agent || /unknown device/i.test(agent)
    ? "Device details unavailable"
    : isMobile ? "Mobile device"
    : operatingSystem === "Operating system unavailable" ? "Device details unavailable"
    : `${operatingSystem} device`;
  return { device, browser, operatingSystem };
}

function SettingsCard({ icon, title, children, danger, description, action, className = "" }) {
  return (
    <section className={`settings-card ${danger ? "settings-card-danger" : ""} ${className}`}>
      <h2>
        <span>{icon}</span>
        <b>{title}</b>
        {action && <div className="settings-card-heading-action">{action}</div>}
      </h2>
      {description && <p className="settings-card-subtitle">{description}</p>}
      <div className="settings-card-body">{children}</div>
    </section>
  );
}

export default function Settings() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const profileDropdownRef = useRef(null);
  const outletCtx = useOutletContext() || {};
  const {
    dashboard,
    refreshDashboard = () => {},
    selectedAccount,
    onSelectAccount,
    selectedCurrency,
    onSelectCurrency,
    onToggleSidebar,
  } = outletCtx;
  const user = dashboard?.user || {};
  const { baseCurrency, changeCurrency, currencies = {} } = useCurrency();
  const { theme, setTheme } = useTheme();
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [isAddSubscriptionOpen, setIsAddSubscriptionOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [activeTab, setActiveTab] = useState(() => {
    const requestedTab = searchParams.get("tab");
    return ["account", "integrations", "preferences"].includes(requestedTab) ? requestedTab : "integrations";
  });
  const [name, setName] = useState(null);
  const profileName = name ?? user.name ?? "";
  const [gmail, setGmail] = useState(null);
  const [regionalPreferences, setRegionalPreferences] = useState(() => {
    try {
      return { dateFormat: "dmy", timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata", numberFormat: "international", ...JSON.parse(localStorage.getItem("subsense-regional-preferences") || "{}") };
    } catch {
      return { dateFormat: "dmy", timeZone: "Asia/Kolkata", numberFormat: "international" };
    }
  });
  function updateRegionalPreference(key, value) {
    setRegionalPreferences((current) => {
      const next = { ...current, [key]: value };
      try { localStorage.setItem("subsense-regional-preferences", JSON.stringify(next)); } catch { /* Keep the current session preference if storage is unavailable. */ }
      return next;
    });
  }
  const currentCurrency = normalizeCurrency(
    baseCurrency || selectedCurrency || dashboard?.fx_metadata?.base_currency || "INR"
  );

  const [busy, setBusy] = useState(false);
  const [accountSecurity, setAccountSecurity] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [securityLoading, setSecurityLoading] = useState(true);
  const [securityError, setSecurityError] = useState("");
  const [securityBusy, setSecurityBusy] = useState(false);
  const [sessionMessage, setSessionMessage] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => {
    function closeProfileMenu(event) {
      if (profileDropdownRef.current && !profileDropdownRef.current.contains(event.target)) {
        setProfileMenuOpen(false);
      }
    }
    function closeProfileOnEscape(event) {
      if (event.key === "Escape") setProfileMenuOpen(false);
    }
    document.addEventListener("mousedown", closeProfileMenu);
    document.addEventListener("keydown", closeProfileOnEscape);
    return () => {
      document.removeEventListener("mousedown", closeProfileMenu);
      document.removeEventListener("keydown", closeProfileOnEscape);
    };
  }, []);

  async function refreshAccountSecurity() {
    setSecurityLoading(true);
    try {
      const [security, activeSessions] = await Promise.all([getAccountSecurity(), getActiveSessions()]);
      setAccountSecurity(security.account || null);
      setSessions(activeSessions.sessions || []);
      setSecurityError("");
    } catch (err) {
      setSecurityError(err.message || "Unable to load account security details.");
    } finally {
      setSecurityLoading(false);
    }
  }

  useEffect(() => {
    const timer = window.setTimeout(() => { refreshAccountSecurity(); }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  async function handleRevokeSession(session) {
    if (!window.confirm(`Sign out ${session.device_name || "this device"}?`)) return;
    setSecurityBusy(true);
    setSessionMessage("");
    try {
      await revokeSession(session.id);
      setSessions((items) => items.filter((item) => item.id !== session.id));
      setSessionMessage("Session signed out.");
    } catch (err) {
      setSessionMessage(err.message || "Unable to sign out this session.");
    } finally {
      setSecurityBusy(false);
    }
  }

  async function handleLogoutAllSessions() {
    if (!window.confirm("Sign out of SubSense AI on all devices, including this one?")) return;
    setSecurityBusy(true);
    setSessionMessage("");
    try {
      await logoutAllSessions();
      await logoutUser({ redirectUrl: "/login" });
    } catch (err) {
      setSessionMessage(err.message || "Unable to sign out of all devices.");
      setSecurityBusy(false);
    }
  }

  const [sourceStatuses, setSourceStatuses] = useState([]);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [smsForwardingStatus, setSmsForwardingStatus] = useState(null);
  const [smsWizardOpen, setSmsWizardOpen] = useState(false);
  const [connectModalSource, setConnectModalSource] = useState(null);
  const [connectInputToken, setConnectInputToken] = useState("");
  const [connectInputPackage, setConnectInputPackage] = useState("");
  const [connectBusy, setConnectBusy] = useState(false);
  const [connectError, setConnectError] = useState("");

  const refreshGmailStatus = async () => {
    try {
      const status = await getGmailStatus();
      setGmail(status);
    } catch {
      setGmail({ connected: false, sync_status: "idle" });
    }
  };

  const refreshSourceStatuses = async () => {
    setSourceLoading(true);
    try {
      const res = await getSourceStatuses();
      setSourceStatuses(res.sources || []);
    } catch (err) {
      console.warn("Failed to load source statuses:", err);
    } finally {
      setSourceLoading(false);
    }
  };

  const refreshSmsForwardingStatus = async () => {
    try { setSmsForwardingStatus(await getSmsForwardingStatus()); }
    catch { setSmsForwardingStatus(null); }
  };

  useEffect(() => {
    const timer = window.setTimeout(() => {
      refreshGmailStatus();
      refreshSourceStatuses();
      refreshSmsForwardingStatus();
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  async function handleSyncSource(sourceKey, sourceName) {
    setBusy(true);
    try {
      const res = await syncSource(sourceKey);
      await refreshDashboard();
      await refreshSourceStatuses();
      await refreshGmailStatus();
      setNotice(
        `${sourceName} synchronized. Checked ${res.checked} subscription(s) (${res.new_count} new, ${res.updated_count} updated).`
      );
    } catch (err) {
      setNotice(err.message || "Failed to sync source.");
      await refreshSourceStatuses();
    } finally {
      setBusy(false);
    }
  }

  async function handleDisconnectSource(sourceKey, sourceName) {
    if (
      !window.confirm(
        `Disconnect ${sourceName}? Your existing imported subscriptions will remain safely preserved.`
      )
    ) {
      return;
    }
    setBusy(true);
    try {
      if (sourceKey === "gmail") {
        await disconnectGmail();
      } else {
        await disconnectSubscriptionSource(sourceKey);
      }
      await refreshSourceStatuses();
      await refreshGmailStatus();
      await refreshDashboard();
      setNotice(`${sourceName} disconnected.`);
    } catch (err) {
      setNotice(err.message || "Failed to disconnect source.");
    } finally {
      setBusy(false);
    }
  }

  async function handleConnectSubmit(e) {
    e.preventDefault();
    if (!connectInputToken.trim()) {
      setConnectError(
        connectModalSource === "google_play"
          ? "Please provide a valid Google Play purchase token."
          : "Please provide a valid Apple Original Transaction ID."
      );
      return;
    }

    setConnectBusy(true);
    setConnectError("");
    try {
      if (connectModalSource === "google_play") {
        const res = await syncSource("google_play", {
          purchase_token: connectInputToken.trim(),
          package_name: connectInputPackage.trim() || undefined,
        });
        setNotice(
          `Google Play subscription verified and linked! Ingested ${res.new_count} new subscription(s).`
        );
      } else if (connectModalSource === "apple_app_store") {
        const res = await syncSource("apple_app_store", {
          original_transaction_id: connectInputToken.trim(),
        });
        setNotice(
          `Apple App Store subscription verified and linked! Ingested ${res.new_count} new subscription(s).`
        );
      }
      setConnectModalSource(null);
      setConnectInputToken("");
      setConnectInputPackage("");
      await refreshSourceStatuses();
      await refreshDashboard();
    } catch (err) {
      setConnectError(err.message || "Verification failed. Check token and credentials.");
    } finally {
      setConnectBusy(false);
    }
  }

  async function saveProfile() {
    setBusy(true);
    try {
      await updateProfile(profileName);
      setName(null);
      await refreshDashboard();
      setNotice("Profile saved successfully.");
    } catch (e) {
      setNotice(e.message || "Unable to save your profile.");
    } finally {
      setBusy(false);
    }
  }

  async function sync() {
    setBusy(true);
    try {
      const activeEmail = selectedAccount || gmail?.active_account || gmail?.email || gmail?.gmail_email || null;
      const res = await syncGmailSubscriptions(activeEmail);
      await refreshDashboard();
      await refreshGmailStatus();
      const newCount = res.new_payments ?? 0;
      setNotice(
        `Gmail scan completed. Ingested ${newCount} new payment receipt(s)${
          res.duplicates_skipped ? ` (${res.duplicates_skipped} existing skipped)` : ""
        }.`
      );
    } catch (e) {
      if (e.code === "AUTH_EXPIRED") {
        setNotice("Your Gmail authorization has expired. Reconnect this account to continue syncing.");
      } else {
        setNotice(e.message || "Unable to sync Gmail.");
      }
      await refreshGmailStatus();
    } finally {
      setBusy(false);
    }
  }

  async function connect() {
    try {
      const { authorizationUrl } = await startGmailConnection();
      window.location.assign(authorizationUrl);
    } catch (e) {
      setNotice(e.message);
    }
  }

  async function disconnect(accountEmail = null) {
    const promptMsg = accountEmail
      ? `Disconnect Gmail account ${accountEmail}? Your existing scanned data will remain safely stored.`
      : "Disconnect Gmail? Your existing scanned data will remain safely stored.";
    if (!window.confirm(promptMsg)) {
      return;
    }
    setBusy(true);
    try {
      await disconnectGmail(accountEmail);
      const storedAcc = localStorage.getItem("subsense-selected-account");
      if (!accountEmail || (storedAcc && storedAcc.toLowerCase() === accountEmail.toLowerCase())) {
        localStorage.removeItem("subsense-selected-account");
        window.dispatchEvent(new Event("subsense-account-changed"));
      }
      await refreshGmailStatus();
      await refreshDashboard();
      setNotice(
        accountEmail
          ? `Disconnected ${accountEmail}. Automatic sync stopped for this account.`
          : "Gmail disconnected. Automatic background synchronization stopped."
      );
    } catch (e) {
      setNotice(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function switchAccount(accountEmail) {
    setBusy(true);
    try {
      if (onSelectAccount) {
        await onSelectAccount(accountEmail);
      } else {
        await selectGmailAccount(accountEmail);
        localStorage.setItem("subsense-selected-account", accountEmail);
      }
      await refreshGmailStatus();
      await refreshDashboard();
      setNotice(`Switched active Gmail account to ${accountEmail}.`);
    } catch (e) {
      setNotice(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleGmailAccountScopeChange(event) {
    const nextAccount = event.target.value;
    if (nextAccount === "all") {
      setBusy(true);
      try {
        if (onSelectAccount) {
          await onSelectAccount("all");
        } else {
          localStorage.setItem("subsense-selected-account", "all");
          window.dispatchEvent(new Event("subsense-account-changed"));
        }
        await refreshDashboard();
        setNotice("Showing data across all connected Gmail accounts.");
      } finally {
        setBusy(false);
      }
      return;
    }
    await switchAccount(nextAccount);
  }

  async function exportMyData() {
    setBusy(true);
    try {
      const [dashboardExport, subscriptionExport] = await Promise.all([
        getDashboard("all", { baseCurrency }),
        getSubscriptions({ account: "all" }),
      ]);
      const payments = dashboardExport.payment_history || [];
      const subscriptions = subscriptionExport.subscriptions || [];
      const amountTotals = payments.reduce((totals, payment) => {
        const currency = normalizeCurrency(payment.currency);
        totals[currency] = (totals[currency] || 0) + (Number(payment.amount) || 0);
        return totals;
      }, {});
      const statusCounts = subscriptions.reduce((counts, subscription) => {
        const status = String(subscription.subscription_status || subscription.status || "unknown");
        counts[status] = (counts[status] || 0) + 1;
        return counts;
      }, {});
      const exportedAt = new Date().toISOString();
      const report = {
        generated_at: exportedAt,
        payment_count: payments.length,
        subscription_count: subscriptions.length,
        subscription_status_counts: statusCounts,
        payment_amount_totals_by_currency: amountTotals,
      };
      const payload = {
        exported_at: exportedAt,
        note: "Reports are generated from the payment and subscription records included in this export; they are not stored separately.",
        payments,
        subscriptions,
        report,
      };
      const file = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(file);
      const link = document.createElement("a");
      link.href = url;
      link.download = "subsense-my-data.json";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setNotice("Your payments, subscriptions, and generated report summary were exported.");
    } catch (error) {
      setNotice(error.message || "Unable to export your data.");
    } finally {
      setBusy(false);
    }
  }

  async function deleteScannedRecords() {
    const confirmed = window.confirm(
      "Delete scanned SubSense data? This removes Gmail and SMS imported payment records, their Gmail/SMS-derived subscriptions, SMS analysis history, and uploaded receipt records/files. It does not disconnect Gmail or delete messages from Gmail, and it keeps manually entered and independently connected source records. This cannot be undone."
    );
    if (!confirmed) return;
    setBusy(true);
    try {
      const result = await deleteScannedData();
      await Promise.all([refreshDashboard(), refreshSourceStatuses()]);
      setNotice(result.message || "Scanned data was deleted.");
    } catch (error) {
      setNotice(error.message || "Unable to delete scanned data.");
    } finally {
      setBusy(false);
    }
  }

  async function permanentlyDeleteAccount() {
    if (!window.confirm("Permanently delete your SubSense AI account and all associated account data? This cannot be undone.")) return;
    if (window.prompt("Type DELETE to confirm permanent account deletion.") !== "DELETE") return;
    setBusy(true);
    try {
      await deleteAccount();
      localStorage.clear();
      window.location.assign("/");
    } catch (error) {
      setNotice(error.message || "Unable to delete your account.");
      setBusy(false);
    }
  }

  const isConnected = Boolean(gmail?.connected);
  const syncStatus = gmail?.sync_status || (isConnected ? "active" : "idle");
  const autoSyncActive = isConnected && ["active", "connected", "healthy", "syncing", "rate_limited"].includes(syncStatus);
  const gmailHealthStatus = ["error", "auth_expired", "rate_limited"].includes(syncStatus) ? syncStatus : isConnected ? "connected" : syncStatus;
  const healthSources = [
    ...sourceStatuses.filter((source) => ["gmail", "manual"].includes(source.source)).map((source) => source.source === "gmail" ? { ...source, status: gmailHealthStatus } : source),
    { source: "sms", status: smsForwardingStatus?.status || "not_connected" },
  ];
  const healthCounts = healthSources.reduce((counts, source) => {
    const status = String(source.status || "not_connected").toLowerCase();
    if (["connected", "active", "healthy"].includes(status)) counts.connected += 1;
    else if (["setup_in_progress", "authorization_pending", "pending", "syncing"].includes(status)) counts.inProgress += 1;
    else if (["error", "failed", "auth_expired", "rate_limited"].includes(status)) counts.error += 1;
    else counts.disconnected += 1;
    return counts;
  }, { connected: 0, inProgress: 0, error: 0, disconnected: 0 });
  const healthTotal = healthSources.length;
  const healthConnectedEnd = healthTotal ? healthCounts.connected / healthTotal * 100 : 0;
  const healthInProgressEnd = healthConnectedEnd + (healthTotal ? healthCounts.inProgress / healthTotal * 100 : 0);
  const healthErrorEnd = healthInProgressEnd + (healthTotal ? healthCounts.error / healthTotal * 100 : 0);
  const healthDonutStyle = { background: healthTotal ? `conic-gradient(#16a34a 0 ${healthConnectedEnd}%, #eab308 ${healthConnectedEnd}% ${healthInProgressEnd}%, #dc3545 ${healthInProgressEnd}% ${healthErrorEnd}%, #e6e2ed ${healthErrorEnd}% 100%)` : "#e6e2ed" };
  return (
    <section className="dashboard-section settings-page">
      <PageHeader title="Settings" subtitle="Manage your profile, integrations, and application preferences." Icon={LuSettings} onToggleSidebar={onToggleSidebar} className="settings-page-header" controlsClassName="settings-header-actions">
          <button type="button" className="settings-add-subscription" onClick={() => setIsAddSubscriptionOpen(true)}>
            <FaPlus aria-hidden="true" /><span>Add Subscription</span>
          </button>
          <CurrencySelector currentCurrency={currentCurrency} onCurrencyChange={onSelectCurrency} />
          <NotificationBell />
          <div className="header-profile-dropdown-wrap settings-profile-dropdown" ref={profileDropdownRef}>
            <button type="button" className="header-user-pill" onClick={() => setProfileMenuOpen((open) => !open)} aria-expanded={profileMenuOpen} aria-haspopup="menu" title={user.email || user.name || "Account"}>
              <span className="header-user-avatar" aria-hidden="true">
                {user.picture || user.profile_picture ? <img src={user.picture || user.profile_picture} alt="" referrerPolicy="no-referrer" /> : (user.name || user.email || "U").charAt(0).toUpperCase()}
              </span>
              <span className="header-user-name">{user.name || user.email?.split("@")[0] || "Account"}</span>
              <FiChevronDown className="header-user-caret" aria-hidden="true" />
            </button>
            {profileMenuOpen && (
              <div className="header-user-menu" role="menu">
                <div className="header-user-menu-info"><strong>{user.name || "Account"}</strong>{user.email && <span>{user.email}</span>}</div>
                <button type="button" role="menuitem" className="header-user-menu-item" onClick={() => { setProfileMenuOpen(false); navigate("/settings"); }}><FiSettings aria-hidden="true" /><span>Account &amp; Theme Settings</span></button>
                <button type="button" role="menuitem" className="header-user-menu-item is-danger" onClick={() => { setProfileMenuOpen(false); logoutUser(); }}><LuLogOut aria-hidden="true" /><span>Logout</span></button>
              </div>
            )}
          </div>
      </PageHeader>

      {notice && <p className="settings-notice">{notice}</p>}

      <div className="settings-tabs" role="tablist" aria-label="Settings categories">
        {[
          ["account", "Account", <LuUserRound key="account-icon" />],
          ["integrations", "Integrations", <LuCable key="integrations-icon" />],
          ["preferences", "Preferences", <LuSlidersHorizontal key="preferences-icon" />],
        ].map(([tab, label, icon]) => (
          <button
            key={tab}
            type="button"
            role="tab"
            id={`settings-tab-${tab}`}
            aria-selected={activeTab === tab}
            aria-controls={`settings-panel-${tab}`}
            className={activeTab === tab ? "settings-tab is-active" : "settings-tab"}
            onClick={() => {
              setActiveTab(tab);
              setSearchParams(tab === "preferences" ? {} : { tab }, { replace: true });
            }}
          >
            {icon}<span>{label}</span>
          </button>
        ))}
      </div>

      <div hidden={activeTab !== "account"} className="settings-tab-panel" id="settings-panel-account" role="tabpanel" aria-labelledby="settings-tab-account">
      <div className="settings-grid settings-account-grid account-cards-grid">
        <SettingsCard icon={<LuUserRound />} title="Personal Information">
          <div className="profile-line account-profile-row">
            <div className="settings-avatar">
              {user.profile_picture ? (
                <img src={user.profile_picture} alt="" />
              ) : (
                (profileName || user.email || "U").charAt(0).toUpperCase()
              )}
            </div>
            <span>
              <b>{user.email}</b>
              <small>Registered email</small>
            </span>
          </div>
          <label className="settings-field">
            Display name
            <input
              value={profileName}
              onChange={(e) => setName(e.target.value)}
              maxLength="120"
            />
          </label>
          <div className="settings-field">
            <div className="settings-currency-field-heading">
              <span>Base currency</span>
              <button type="button" className="settings-add-currency-inline" onClick={() => setIsAddModalOpen(true)}>
                + Add currency
              </button>
            </div>
            <select
              value={currentCurrency}
              onChange={async (e) => {
                const newCode = e.target.value;
                try {
                  await changeCurrency(newCode);
                  if (onSelectCurrency) onSelectCurrency(newCode);
                  setNotice(`Base currency set to ${newCode}. Dashboard totals updated.`);
                  refreshDashboard();
                } catch (err) {
                  setNotice(err.message || "Failed to update base currency preference.");
                }
              }}
            >
              <optgroup label="Standard Currencies">
                {(currencies?.default_currencies || SUPPORTED_BASE_CURRENCIES).map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code} ({c.symbol}) — {c.name}
                  </option>
                ))}
              </optgroup>
              {currencies?.custom_currencies && currencies.custom_currencies.length > 0 && (
                <optgroup label="Custom & Added Currencies">
                  {currencies.custom_currencies.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code} ({c.symbol}) — {c.name} {c.is_custom ? "[Custom]" : c.provider_supported ? "[Live]" : "[Manual]"}
                    </option>
                  ))}
                </optgroup>
              )}
            </select>
          </div>
          <div className="account-created-row"><span>Account created</span><b>{formatAccountDate(accountSecurity?.created_at)}</b></div>
          <button className="settings-primary" disabled={busy} onClick={saveProfile}>
            Save profile
          </button>
        </SettingsCard>

        <SettingsCard icon={<LuShieldCheck />} title="Login & Security">
          <div className="account-security-section account-email-verification">
            <div className="account-security-section-heading"><span><FaEnvelope aria-hidden="true" /></span><b>Email Verification</b></div>
            <div className={`account-verification ${!accountSecurity ? "is-unavailable" : accountSecurity.email_verified ? "is-verified" : "is-unverified"}`}>
              {!accountSecurity ? <LuCircleHelp /> : accountSecurity.email_verified ? <LuCircleCheck /> : <LuCircleX />}
              <span><small>{user.email || "Registered email unavailable"}</small></span>
              {securityLoading ? <b className="account-verification-badge is-pending">Checking</b> : !accountSecurity ? <b className="account-verification-badge is-pending">Unavailable</b> : accountSecurity.email_verified ? <b className="account-verification-badge is-verified">Verified</b> : <b className="account-verification-badge is-unverified">Not verified</b>}
              {!securityLoading && accountSecurity && !accountSecurity.email_verified && user.email && <Link className="account-verification-action" to={`/verify-email?email=${encodeURIComponent(user.email)}`}>Verify email</Link>}
            </div>
          </div>
          <div className="settings-google-connection">
            <div className="settings-google-connection-info">
              <span className="settings-google-icon"><FcGoogle aria-hidden="true" /></span>
              <span className="settings-google-copy"><b>Google Sign-In</b><small>Linked to your account</small></span>
            </div>
            {securityLoading ? <b className="account-verification-badge is-pending">Checking</b> : accountSecurity?.google_sign_in ? <b className="account-verification-badge is-verified">Connected</b> : <b className="account-verification-badge is-unverified">Not Connected</b>}
          </div>
          <div className="account-security-section account-password-section">
            <div className="account-security-section-heading">
              <span><LuKeyRound aria-hidden="true" /></span>
              <b>Change Password</b>
            </div>
            <p className="account-password-description">{accountSecurity?.google_sign_in && !accountSecurity?.has_password ? "This account uses Google Sign-In and does not have a local password." : "Change your SubSense AI password securely from this account."}</p>
            {securityLoading ? <p className="account-muted">Loading password settings…</p> : accountSecurity?.google_sign_in && !accountSecurity?.has_password && (
              <div className="account-provider-note">
                <b>Google Sign-In Account</b>
                <span>You can keep using Google sign-in or set a separate SubSense AI password after verifying your email. This will not change your Google Account password.</span>
              </div>
            )}
            {!securityLoading && accountSecurity?.has_password && (
              <button type="button" className="settings-primary account-change-password-button" onClick={() => navigate("/change-password")}>
                <LuKeyRound aria-hidden="true" />
                Change Password
              </button>
            )}
            {!securityLoading && accountSecurity?.google_sign_in && !accountSecurity?.has_password && (
              <button type="button" className="settings-primary account-change-password-button" onClick={() => navigate("/change-password")}>
                <LuKeyRound aria-hidden="true" /> Set Password
              </button>
            )}
            {!securityLoading && !accountSecurity?.has_password && !accountSecurity?.google_sign_in && (
              <p className="account-muted">Password settings are unavailable for this account.</p>
            )}
          </div>
        </SettingsCard>

      </div>

      <SettingsCard
        icon={<LuMonitorSmartphone />}
        title="Active Sessions"
        className="settings-sessions-card"
        description="Signed-in devices and their most recent activity."
        action={<button type="button" className="settings-danger-outline" disabled={securityBusy || securityLoading || sessions.length === 0} onClick={handleLogoutAllSessions}><LuLogOut /> Sign out all devices</button>}
      >
          {securityLoading ? <p className="account-muted">Loading active sessions…</p> : securityError ? (
            <div className="account-load-error"><span>Account security details could not be loaded.</span><button type="button" onClick={refreshAccountSecurity}>Try again</button></div>
          ) : sessions.length ? (
              <div className="account-session-list">
                {sessions.map((session) => {
                  const deviceDetails = describeSession(session);
                  return (
                    <article className={`account-session ${session.current ? "is-current" : ""}`} key={session.id}>
                      <div className="account-session-icon"><LuMonitorSmartphone /></div>
                      <div className="account-session-info">
                        <div className="account-session-title"><b>{session.current ? "This device" : deviceDetails.device}</b>{session.current && <span>Current device</span>}</div>
                        <small className="account-session-platform">{deviceDetails.browser} <i aria-hidden="true">·</i> {deviceDetails.operatingSystem}</small>
                        <small><LuClock3 /> {session.current ? "Current session" : "Last active"}: {formatAccountTimestamp(session.last_used_at)}</small>
                        <small><LuClock3 /> Signed in {formatAccountTimestamp(session.created_at)}</small>
                      </div>
                      {!session.current && <button type="button" className="account-revoke-action" disabled={securityBusy} onClick={() => handleRevokeSession(session)}>Sign out</button>}
                    </article>
                  );
                })}
                {!sessions.some((session) => session.current) && <p className="account-muted">The current device could not be identified from the active session data.</p>}
              </div>
            ) : <p className="account-muted">No active sessions were returned by the server.</p>}
      </SettingsCard>
      {sessionMessage && <p className="account-security-message" role="status">{sessionMessage}</p>}
      </div>

      <div hidden={activeTab !== "integrations"} className="settings-tab-panel" id="settings-panel-integrations" role="tabpanel" aria-labelledby="settings-tab-integrations">
      <div className="settings-integrations-layout">
      <div className="settings-integrations-main">
      <section className="settings-integrations-banner">
        <div><span>INTEGRATIONS</span><h2>Connected Subscription Sources</h2><p>Connect real subscription sources to detect and reconcile leaks across your accounts.</p></div>
        <div className="settings-integrations-illustration" aria-hidden="true"><LuCable /><FaLink /><FaEnvelope /></div>
      </section>
      <div className="settings-grid settings-integrations-grid">
        {/* Connected Sources Hub (Phase 3 Multi-Source Integrations) */}
        <SettingsCard className="settings-source-hub" icon={<FaLink />} title="Subscription Sources" description="Connection status and actions for your configured sources.">
          {sourceLoading && <p className="settings-help" role="status">Loading integration status…</p>}

          <div className="connected-sources-grid">
            {sourceStatuses.filter((src) => ["gmail", "manual"].includes(src.source)).map((src) => {
              const isSrcConnected = src.source === "gmail" ? Boolean(gmail?.connected) : src.status === "connected" || src.source === "manual";
              const isSrcNotConfigured = src.status === "not_configured";
              const isSrcError = src.status === "error" || (src.source === "gmail" && !gmail?.connected && ["error", "auth_expired"].includes(gmail?.sync_status));

              const sourceName = { gmail: "Gmail", manual: "Manual Entry", google_play: "Google Play", apple_app_store: "Apple App Store" }[src.source] || src.source;
              let brandIcon = <SiGmail />;
              let iconClass = "icon-gmail";
              if (src.source === "google_play") {
                brandIcon = <FaGooglePlay />;
                iconClass = "icon-google_play";
              } else if (src.source === "apple_app_store") {
                brandIcon = <FaApple />;
                iconClass = "icon-apple_app_store";
              } else if (src.source === "manual") {
                brandIcon = <FaLayerGroup />;
                iconClass = "icon-manual";
              }

              return (
                <div
                  key={src.source}
                  className={`source-integration-card status-${src.status}`}
                >
                  <div className="source-integration-header">
                    <div className="source-brand-info">
                      <div className={`source-brand-icon ${iconClass}`}>
                        {brandIcon}
                      </div>
                      <div className="source-brand-titles">
                        <h4>{sourceName}</h4>
                        <p>{src.source === "gmail" ? "Gmail Subscription Scanner" : src.source === "manual" ? "Direct / Manual Entries" : src.description}</p>
                      </div>
                    </div>

                    <div>
                      {isSrcConnected && !isSrcError && (
                        <span className="source-status-badge connected">
                          <FaCheckCircle /> {src.source === "manual" ? "Available" : "Connected"}
                        </span>
                      )}
                      {!isSrcConnected && !isSrcNotConfigured && !isSrcError && (
                        <span className="source-status-badge not_connected">
                          ○ Not Connected
                        </span>
                      )}
                      {isSrcNotConfigured && (
                        <span className="source-status-badge not_configured">
                          <FaExclamationTriangle /> Not Configured
                        </span>
                      )}
                      {isSrcError && (
                        <span className="source-status-badge error">
                          <FaExclamationTriangle /> Connection Error
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="source-integration-body">
                    <div>{src.source === "manual" ? "Add and manage subscriptions yourself whenever a service is not available through a connected source." : src.source === "gmail" ? "Scan connected Gmail receipts and renewal notices for subscription activity." : src.description}</div>

                    {isSrcConnected && (
                      <div className="source-meta-row">
                        {(src.account_identifier || src.source === "manual") && (
                          <div className="source-meta-item">
                            Account / Identifier: <strong>{src.account_identifier || "Manual entry"}</strong>
                          </div>
                        )}
                        <div className="source-meta-item">
                          Active Subscriptions: <strong>{src.active_subscriptions_count}</strong>
                        </div>
                        {src.source === "gmail" && (
                          <div className="source-meta-item">
                            Last Synced: <strong>{time(src.last_synced_at || gmail?.last_synced_at)}</strong>
                          </div>
                        )}
                      </div>
                    )}

                    {isSrcNotConfigured && (
                      <div className="source-config-notice">
                        <strong>Administrator configuration is required.</strong>
                        <div>
                          {src.source === "google_play"
                            ? "Configure GOOGLE_PLAY_SERVICE_ACCOUNT_KEY and GOOGLE_PLAY_PACKAGE_NAME in the server environment to enable Google Play Developer API verification."
                            : src.source === "apple_app_store"
                            ? "Configure APPLE_KEY_ID, APPLE_ISSUER_ID, APPLE_PRIVATE_KEY, and APPLE_BUNDLE_ID in the server environment to enable Apple StoreKit Server API verification."
                            : "Configure Google OAuth Client credentials in the server environment."}
                        </div>
                      </div>
                    )}

                    {isSrcError && (
                      <div className="source-error-notice">
                        <strong>Provider verification error:</strong> {src.last_error || "Failed to authenticate with external API."}
                      </div>
                    )}
                  </div>

                  <div className="source-actions-row">
                    {src.source === "gmail" && !isSrcConnected && !isSrcNotConfigured && (
                      <button type="button" className="settings-primary" onClick={connect}>Connect Gmail</button>
                    )}
                    {src.source === "gmail" && isSrcConnected && <button type="button" className="settings-source-manage-button" onClick={() => document.getElementById("gmail-sync-section")?.scrollIntoView({ behavior: "smooth", block: "center" })}>Manage Source <span aria-hidden="true">→</span></button>}

                    {src.source === "google_play" && (
                      <>
                        {isSrcConnected && (
                          <>
                            <button
                              type="button"
                              className="settings-primary"
                              style={{ padding: "0.35rem 0.75rem", fontSize: "0.82rem" }}
                              disabled={busy}
                              onClick={() => handleSyncSource("google_play", "Google Play")}
                            >
                              <FaSyncAlt className={busy ? "ask-ai-spin" : ""} /> Sync Now
                            </button>
                            <button
                              type="button"
                              className="settings-secondary"
                              style={{ padding: "0.35rem 0.75rem", fontSize: "0.82rem" }}
                              disabled={busy}
                              onClick={() => {
                                setConnectModalSource("google_play");
                                setConnectInputToken("");
                                setConnectError("");
                              }}
                            >
                              Link Purchase
                            </button>
                            <button
                              type="button"
                              className="settings-danger-outline"
                              style={{ padding: "0.35rem 0.75rem", fontSize: "0.82rem" }}
                              disabled={busy}
                              onClick={() => handleDisconnectSource("google_play", "Google Play")}
                            >
                              Disconnect
                            </button>
                          </>
                        )}
                        {src.status === "not_connected" && (
                          <button
                            type="button"
                            className="settings-primary"
                            style={{ padding: "0.35rem 0.75rem", fontSize: "0.82rem" }}
                            onClick={() => {
                              setConnectModalSource("google_play");
                              setConnectInputToken("");
                              setConnectError("");
                            }}
                          >
                            Connect
                          </button>
                        )}
                        {isSrcError && (
                          <>
                            <button
                              type="button"
                              className="settings-primary"
                              style={{ padding: "0.35rem 0.75rem", fontSize: "0.82rem" }}
                              onClick={() => {
                                setConnectModalSource("google_play");
                                setConnectInputToken("");
                                setConnectError("");
                              }}
                            >
                              Retry Verification
                            </button>
                            <button
                              type="button"
                              className="settings-danger-outline"
                              style={{ padding: "0.35rem 0.75rem", fontSize: "0.82rem" }}
                              disabled={busy}
                              onClick={() => handleDisconnectSource("google_play", "Google Play")}
                            >
                              Clear
                            </button>
                          </>
                        )}
                      </>
                    )}

                    {src.source === "apple_app_store" && (
                      <>
                        {isSrcConnected && (
                          <>
                            <button
                              type="button"
                              className="settings-primary"
                              style={{ padding: "0.35rem 0.75rem", fontSize: "0.82rem" }}
                              disabled={busy}
                              onClick={() => handleSyncSource("apple_app_store", "Apple App Store")}
                            >
                              <FaSyncAlt className={busy ? "ask-ai-spin" : ""} /> Sync Now
                            </button>
                            <button
                              type="button"
                              className="settings-secondary"
                              style={{ padding: "0.35rem 0.75rem", fontSize: "0.82rem" }}
                              disabled={busy}
                              onClick={() => {
                                setConnectModalSource("apple_app_store");
                                setConnectInputToken("");
                                setConnectError("");
                              }}
                            >
                              Link Transaction
                            </button>
                            <button
                              type="button"
                              className="settings-danger-outline"
                              style={{ padding: "0.35rem 0.75rem", fontSize: "0.82rem" }}
                              disabled={busy}
                              onClick={() => handleDisconnectSource("apple_app_store", "Apple App Store")}
                            >
                              Disconnect
                            </button>
                          </>
                        )}
                        {src.status === "not_connected" && (
                          <button
                            type="button"
                            className="settings-primary"
                            style={{ padding: "0.35rem 0.75rem", fontSize: "0.82rem" }}
                            onClick={() => {
                              setConnectModalSource("apple_app_store");
                              setConnectInputToken("");
                              setConnectError("");
                            }}
                          >
                            Connect
                          </button>
                        )}
                        {isSrcError && (
                          <>
                            <button
                              type="button"
                              className="settings-primary"
                              style={{ padding: "0.35rem 0.75rem", fontSize: "0.82rem" }}
                              onClick={() => {
                                setConnectModalSource("apple_app_store");
                                setConnectInputToken("");
                                setConnectError("");
                              }}
                            >
                              Retry Verification
                            </button>
                            <button
                              type="button"
                              className="settings-danger-outline"
                              style={{ padding: "0.35rem 0.75rem", fontSize: "0.82rem" }}
                              disabled={busy}
                              onClick={() => handleDisconnectSource("apple_app_store", "Apple App Store")}
                            >
                              Clear
                            </button>
                          </>
                        )}
                      </>
                    )}

                    {src.source === "manual" && <Link className="settings-manual-source-link" to="/subscriptions">Manage Manual Subscriptions <span aria-hidden="true">→</span></Link>}
                  </div>
                </div>
              );
            })}
            <div className={`source-integration-card source-sms-card status-${smsForwardingStatus?.status === "connected" ? "connected" : "not_connected"}`}>
              <div className="source-integration-header">
                <div className="source-brand-info">
                  <div className="source-brand-icon icon-manual"><FiMessageSquare /></div>
                  <div className="source-brand-titles">
                    <h4>SMS Forwarding</h4>
                    <p>Forwarded transaction message scanner</p>
                  </div>
                </div>
                <span className={`source-status-badge ${smsForwardingStatus?.status === "connected" ? "connected" : smsForwardingStatus?.status === "setup_in_progress" ? "in_progress" : "not_connected"}`}>
                  {smsForwardingStatus?.status === "connected" ? <><FaCheckCircle /> Connected</> : smsForwardingStatus?.status === "setup_in_progress" ? "Setup In Progress" : "Not Connected"}
                </span>
              </div>
              <div className="source-integration-body">
                <div>Connect forwarded transaction SMS messages to identify recurring payments.</div>
                <div className="source-meta-row">SMS forwarding must be configured by you. SubSense AI cannot directly read your phone’s SMS inbox.</div>
              </div>
              <div className="source-actions-row">
                <button type="button" className="settings-primary" onClick={() => setSmsWizardOpen(true)}>
                  {smsForwardingStatus?.status === "connected" ? "Manage Connection" : smsForwardingStatus?.status === "setup_in_progress" ? "Verify Connection" : "Connect SMS"}
                </button>
              </div>
            </div>
          </div>
        </SettingsCard>

        {/* Gmail Connection & Background Sync */}
        <SettingsCard
          className="settings-gmail-sync-card"
          icon={<SiGmail />}
          title="Gmail Synchronization"
          description="SubSense monitors receipts and subscription renewals in the background."
          action={(dashboard?.available_accounts?.length > 0 || (gmail?.accounts && gmail.accounts.length > 0)) && (
            <div className="settings-field integration-active-account-selector">
              <label htmlFor="gmail-account-scope">Active Gmail account</label>
              <select
                id="gmail-account-scope"
                value={selectedAccount || dashboard?.active_account || gmail?.active_account || gmail?.email || ""}
                disabled={busy}
                onChange={handleGmailAccountScopeChange}
                aria-label="Select Gmail account for application data"
              >
                <option value="all">All accounts</option>
                {(dashboard?.available_accounts?.length ? dashboard.available_accounts : (gmail?.accounts || [])).map((account) => (
                  <option key={account.id || account.email} value={account.email}>
                    {account.email}{account.sync_status === "disconnected" ? " (Disconnected — historical)" : ""}
                  </option>
                ))}
              </select>
            </div>
          )}
        >
          <div className="gmail-sync-box" id="gmail-sync-section">
            <div className="gmail-status-header">
              <div>
                <span className={`gmail-connection-pill ${isConnected ? "connected" : "disconnected"}`}>
                  {isConnected ? "● Connected" : "● Disconnected"}
                </span>
                <b>{isConnected ? (gmail?.active_account || gmail?.email || gmail?.gmail_email || "Connected") : "No Gmail connected"}{isConnected && <small className="gmail-last-sync-label">Last synced {time(gmail?.last_synced_at)}</small>}</b>
              </div>

              {/* Sync Status Badge */}
              <div className="sync-status-wrapper">
                {syncStatus === "auth_expired" ? (
                  <span className="sync-badge sync-badge-expired">
                    <FaExclamationTriangle /> Re-auth required
                  </span>
                ) : syncStatus === "syncing" || busy ? (
                  <span className="sync-badge sync-badge-syncing">
                    <FaSyncAlt className="ask-ai-spin" /> Syncing...
                  </span>
                ) : syncStatus === "rate_limited" ? (
                  <span className="sync-badge sync-badge-warning">
                    <FaClock /> Rate limited (retrying)
                  </span>
                ) : syncStatus === "error" ? (
                  <span className="sync-badge sync-badge-error">
                    <FaExclamationTriangle /> Sync issue
                  </span>
                ) : isConnected ? (
                  <span className={`sync-badge ${autoSyncActive ? "sync-badge-active" : "sync-badge-idle"}`}>
                    <FaCheckCircle /> {autoSyncActive ? "Auto-sync active" : "Auto-sync inactive"}
                  </span>
                ) : (
                  <span className="sync-badge sync-badge-idle">
                    ○ Idle
                  </span>
                )}
              </div>
              {isConnected && <details className="gmail-action-menu">
                <summary aria-label="Gmail connection actions" title="Gmail connection actions">⋮</summary>
                <div>
                  <button type="button" onClick={() => { connect(); }}>Reconnect Gmail</button>
                  <button type="button" className="is-danger" disabled={busy} onClick={() => { disconnect(); }}>Disconnect Gmail</button>
                </div>
              </details>}
            </div>

            {/* Live sync schedule and result details */}
            <div className="gmail-sync-details">
              <div className="sync-detail-item">
                <FaClock aria-hidden="true" />
                <span className="sync-detail-label">Next sync</span>
                <strong className="sync-detail-value">
                  {formatNextSync(gmail?.next_sync_at, isConnected)}
                </strong>
              </div>
              <div className="sync-detail-item">
                <LuCable aria-hidden="true" />
                <span className="sync-detail-label">Sync frequency</span>
                <strong className="sync-detail-value">
                  {gmail?.sync_interval_minutes ? `Every ${gmail.sync_interval_minutes} minutes` : "Not available"}
                </strong>
              </div>
              <div className="sync-detail-item">
                <FaSyncAlt aria-hidden="true" />
                <span className="sync-detail-label">Total syncs</span>
                <strong className="sync-detail-value">{Number.isFinite(Number(gmail?.total_syncs ?? gmail?.sync_count)) ? Number(gmail?.total_syncs ?? gmail?.sync_count) : "Not tracked"}</strong>
              </div>
              <div className="sync-detail-item">
                <LuCircleCheck aria-hidden="true" />
                <span className="sync-detail-label">Sync status</span>
                <strong className="sync-detail-value capitalize">
                  {syncStatus === "auth_expired" || syncStatus === "error" || syncStatus === "rate_limited"
                    ? "Failed"
                    : syncStatus === "syncing" || busy
                    ? "Syncing"
                    : isConnected && ["active", "connected", "healthy"].includes(syncStatus)
                    ? "Healthy"
                    : "Inactive"}
                </strong>
              </div>
            </div>

            {/* Expired Auth Alert Banner */}
            {syncStatus === "auth_expired" && (
              <div className="sync-alert-banner">
                <FaExclamationTriangle />
                <div>
                  <strong>Google authorization expired or revoked</strong>
                  <p>
                    Google refreshed permissions or token expired. Click &quot;Reconnect
                    account&quot; to restore automatic subscription detection.
                  </p>
                </div>
              </div>
            )}

            {/* Last Error Banner if present */}
            {gmail?.last_error && syncStatus !== "auth_expired" && (
              <p className="sync-error-hint">
                <small>Notice: {gmail.last_error}</small>
              </p>
            )}
          </div>

          <p className="settings-help">
            SubSense monitors receipts and subscription renewals in the background. Only
            financial emails are processed; personal communications are never read or stored.
          </p>
          <div className="settings-actions">
            {isConnected ? (
              <>
                <button
                  className="settings-primary"
                  disabled={busy}
                  onClick={sync}
                  title="Trigger immediate incremental scan"
                >
                  <FaSyncAlt className={busy ? "ask-ai-spin" : ""} />
                  {busy ? "Scanning Gmail..." : "Refresh Sync"}
                </button>
                <button
                  className={
                    syncStatus === "auth_expired" ? "settings-primary" : "settings-secondary"
                  }
                  onClick={connect}
                >
                  {syncStatus === "auth_expired" ? "Reconnect account" : "Change / reconnect"}
                </button>
                <button
                  className="settings-danger-outline"
                  disabled={busy}
                  onClick={disconnect}
                >
                  Disconnect
                </button>
              </>
            ) : (
              <button className="settings-primary" onClick={connect}>
                Connect Gmail
              </button>
            )}
          </div>
        </SettingsCard>

      </div>
      </div>
      <aside className="settings-integrations-aside">
        <SettingsCard className="settings-integration-health-card" icon={<LuCircleCheck />} title="Integration Health" description="Overall status of your connected sources.">
          <div className="settings-integration-health">
            <div className="settings-integration-donut" style={healthDonutStyle} role="img" aria-label={`${healthCounts.connected} connected, ${healthCounts.inProgress} in progress, ${healthCounts.error} errors, ${healthCounts.disconnected} not connected`}><span>{healthTotal}</span></div>
            <div className="settings-integration-health-legend">
              <div><i className="is-connected" /><span>Connected</span><b>{healthCounts.connected}</b></div>
              <div><i className="is-progress" /><span>In progress</span><b>{healthCounts.inProgress}</b></div>
              <div><i className="is-error" /><span>Error</span><b>{healthCounts.error}</b></div>
              <div><i className="is-disconnected" /><span>Not connected</span><b>{healthCounts.disconnected}</b></div>
            </div>
          </div>
          <p className="settings-integration-total">Total integrations {healthTotal}</p>
        </SettingsCard>
      </aside>
      </div>
      </div>

      <div hidden={activeTab !== "preferences"} className="settings-tab-panel" id="settings-panel-preferences" role="tabpanel" aria-labelledby="settings-tab-preferences">
      <div className="settings-grid settings-preferences-grid">
        <SettingsCard icon={<FaPalette />} title="Appearance & Display" description="Customize how SubSense AI looks and feels.">
          <div className="settings-field preference-theme-field">
            <div className="theme-switcher-grid" role="radiogroup" aria-label="Application theme">
              <button
                type="button"
                role="radio"
                aria-checked={theme === "light"}
                className={`theme-option-card ${theme === "light" ? "is-selected" : ""}`}
                onClick={() => {
                  setTheme("light");
                  setNotice("Switched to Purple & Lavender Theme.");
                }}
              >
                <div className="theme-option-preview preview-light" aria-hidden="true">
                  <span className="preview-sidebar" />
                  <div className="preview-content">
                    <span className="preview-bar" />
                    <span className="preview-card-strip" />
                  </div>
                </div>
                <div className="theme-option-meta">
                  <span className="theme-option-title">
                    <FiSun aria-hidden="true" />
                    Purple &amp; Lavender
                  </span>
                  {theme === "light" && <span className="theme-active-badge">Active</span>}
                </div>
                <span className="theme-option-desc">
                  Premium white dashboard framed in soft lavender &amp; purple
                </span>
              </button>

              <button
                type="button"
                role="radio"
                aria-checked={theme === "dark"}
                className={`theme-option-card ${theme === "dark" ? "is-selected" : ""}`}
                onClick={() => {
                  setTheme("dark");
                  setNotice("Switched to Original Dark Theme.");
                }}
              >
                <div className="theme-option-preview preview-dark" aria-hidden="true">
                  <span className="preview-sidebar" />
                  <div className="preview-content">
                    <span className="preview-bar" />
                    <span className="preview-card-strip" />
                  </div>
                </div>
                <div className="theme-option-meta">
                  <span className="theme-option-title">
                    <FiMoon aria-hidden="true" />
                    Original Dark
                  </span>
                  {theme === "dark" && <span className="theme-active-badge">Active</span>}
                </div>
                <span className="theme-option-desc">
                  Midnight navy canvas with elevated dark surfaces &amp; purple glow
                </span>
              </button>
            </div>
          </div>
        </SettingsCard>

        <SettingsCard className="regional-preferences-card" icon={<LuGlobe />} title="Regional Preferences" description="Set your region, currency and date/time format.">
          <div className="regional-preference-grid">
            <div className="regional-currency-field">
            <label className="settings-field" htmlFor="regional-base-currency">
              Base Currency
              <select
                id="regional-base-currency"
                value={currentCurrency}
                onChange={async (event) => {
                  const nextCurrency = event.target.value;
                  try {
                    await changeCurrency(nextCurrency);
                    onSelectCurrency?.(nextCurrency);
                    await refreshDashboard();
                    setNotice(`Base currency set to ${nextCurrency}.`);
                  } catch (error) { setNotice(error.message || "Unable to update base currency."); }
                }}
              >
                {(currencies?.default_currencies || SUPPORTED_BASE_CURRENCIES).map((currency) => (
                  <option key={currency.code} value={currency.code}>{currency.code} ({currency.symbol}) — {currency.name}</option>
                ))}
                {(currencies?.custom_currencies || []).map((currency) => (
                  <option key={currency.code} value={currency.code}>{currency.code} ({currency.symbol}) — {currency.name}</option>
                ))}
              </select>
              <small className="regional-field-help">Used for subscription totals and currency conversions.</small>
            </label>
            <button type="button" className="preference-add-currency" onClick={() => setIsAddModalOpen(true)}>+ Add currency</button>
            </div>
            <label className="settings-field">
              Date Format
              <select value={regionalPreferences.dateFormat} onChange={(event) => updateRegionalPreference("dateFormat", event.target.value)}>
                <option value="dmy">DD/MM/YYYY</option><option value="mdy">MM/DD/YYYY</option><option value="ymd">YYYY-MM-DD</option>
              </select>
            </label>
            <label className="settings-field">
              Time Zone
              <select value={regionalPreferences.timeZone} onChange={(event) => updateRegionalPreference("timeZone", event.target.value)}>
                {[...new Set([regionalPreferences.timeZone, "Asia/Kolkata", "UTC", "America/New_York", "America/Los_Angeles", "Europe/London", "Europe/Paris", "Asia/Dubai", "Asia/Singapore", "Australia/Sydney"])].map((zone) => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}
              </select>
            </label>
            <label className="settings-field">
              Number Format
              <select value={regionalPreferences.numberFormat} onChange={(event) => updateRegionalPreference("numberFormat", event.target.value)}>
                <option value="international">1,234,567.89</option><option value="indian">12,34,567.89</option><option value="european">1.234.567,89</option><option value="space">1 234 567,89</option>
              </select>
            </label>
          </div>
        </SettingsCard>
      </div>

      <div className="settings-grid settings-privacy-grid">
        <SettingsCard icon={<LuCable />} title="Connected Data Sources" description="Connection status reflects the sources configured for your account.">
          {sourceLoading && <p className="settings-help" role="status">Loading connected sources...</p>}
          <div className="settings-privacy-source-list">
            {sourceStatuses.filter((source) => ["gmail", "manual"].includes(source.source)).map((source) => {
              const names = { gmail: "Gmail", manual: "Manual Entry" };
              const connected = source.source === "gmail" ? Boolean(gmail?.connected) : true;
              const label = connected ? (source.source === "manual" ? "Available" : "Connected") : ["error", "auth_expired"].includes(gmail?.sync_status) ? "Connection error" : "Not connected";
              return <button type="button" className="settings-privacy-source" key={source.source} onClick={() => { setActiveTab("integrations"); setSearchParams({ tab: "integrations" }, { replace: true }); }}>
                <span className="settings-privacy-source-main"><i>{source.source === "gmail" ? <SiGmail /> : <FaLayerGroup />}</i><span><strong>{names[source.source] || source.source}</strong><small>{source.source === "gmail" ? "Scan receipts and subscription activity." : "Add and manage subscriptions manually."}</small></span></span>
                <b className={connected ? "is-connected" : ""}>{label}</b><FiChevronDown className="settings-source-row-arrow" aria-hidden="true" />
              </button>;
            })}
            <button type="button" className="settings-privacy-source" onClick={() => { setActiveTab("integrations"); setSearchParams({ tab: "integrations" }, { replace: true }); }}>
              <span className="settings-privacy-source-main"><i><FiMessageSquare /></i><span><strong>SMS Forwarding</strong><small>Forward transaction SMS to track payments.</small></span></span>
              <b className={smsForwardingStatus?.status === "connected" ? "is-connected" : smsForwardingStatus?.status === "setup_in_progress" ? "is-progress" : ""}>{smsForwardingStatus?.status === "connected" ? "Connected" : smsForwardingStatus?.status === "setup_in_progress" ? "Setup in Progress" : smsForwardingStatus ? "Not Connected" : "Status unavailable"}</b><FiChevronDown className="settings-source-row-arrow" aria-hidden="true" />
            </button>
          </div>
          <p className="settings-privacy-note">SubSense AI processes data from sources you connect or provide. SMS forwarding must be configured by you; the app cannot directly read your phone’s SMS inbox.</p>
        </SettingsCard>

        <SettingsCard
          className="settings-privacy-actions-card"
          icon={<LuShieldCheck />}
          title="Your Data & Privacy"
          description="Export your data or manage account deletion. Destructive actions require confirmation."
        >
          <div className="data-privacy-actions">
            <div className="data-privacy-action">
              <span><b>Export My Data</b><small>Download payments, subscriptions and a summary report as JSON.</small></span>
              <button type="button" className="settings-primary" disabled={busy} onClick={exportMyData}><LuDownload /> {busy ? "Preparing…" : "Export data"}</button>
            </div>
            <div className="data-privacy-action">
              <span><b>Delete Scanned Data</b><small>Remove imported Gmail/SMS payments, derived subscriptions, SMS history and uploaded receipt files.</small></span>
              <button type="button" className="settings-danger-outline" disabled={busy} onClick={deleteScannedRecords}>Delete scanned data</button>
            </div>
            <div className="data-privacy-action is-destructive">
              <span><b>Delete Account</b><small>Permanently delete your account and associated records. Gmail messages are not deleted.</small></span>
              <button type="button" className="settings-danger" disabled={busy} onClick={permanentlyDeleteAccount}>Delete account</button>
            </div>
          </div>
        </SettingsCard>
      </div>
      </div>

      <AddCurrencyModal
        isOpen={isAddModalOpen}
        onClose={() => setIsAddModalOpen(false)}
        onAdded={(newCode) => {
          changeCurrency(newCode);
          setNotice(`Currency ${newCode} added and selected.`);
        }}
      />
      <AddSubscriptionModal
        isOpen={isAddSubscriptionOpen}
        onClose={() => setIsAddSubscriptionOpen(false)}
        onAdded={refreshDashboard}
      />
      <SmsForwardingWizard
        isOpen={smsWizardOpen}
        onClose={() => setSmsWizardOpen(false)}
        onChanged={(nextStatus) => { setSmsForwardingStatus(nextStatus); refreshDashboard(); }}
      />

      {/* Connect / Link Source Modal */}
      {connectModalSource && (
        <div className="source-modal-overlay" onClick={() => setConnectModalSource(null)}>
          <div className="source-modal-content" onClick={(e) => e.stopPropagation()}>
            <div className="source-modal-header">
              <h3>
                {connectModalSource === "google_play"
                  ? "Connect Google Play Subscription"
                  : "Connect Apple App Store Subscription"}
              </h3>
              <button
                type="button"
                className="source-modal-close"
                onClick={() => setConnectModalSource(null)}
              >
                <FaTimes />
              </button>
            </div>

            <form onSubmit={handleConnectSubmit}>
              <div className="source-modal-body">
                <p>
                  {connectModalSource === "google_play"
                    ? "Enter an authentic Google Play purchase token. SubSense AI validates the token directly against the Google Play Developer Android Publisher API (v3) using official service account authorization."
                    : "Enter an Apple StoreKit Original Transaction ID. SubSense AI connects directly to the Apple App Store Server API using ECDSA ES256 StoreKit credentials."}
                </p>

                <div className="source-modal-form">
                  <label>
                    {connectModalSource === "google_play"
                      ? "Purchase Token (Required)"
                      : "Original Transaction ID (Required)"}
                    <input
                      type="text"
                      placeholder={
                        connectModalSource === "google_play"
                          ? "e.g. pbagbkad... (Google Play token)"
                          : "e.g. 1000000000000001 (Apple Original Transaction ID)"
                      }
                      value={connectInputToken}
                      onChange={(e) => setConnectInputToken(e.target.value)}
                      required
                      autoFocus
                    />
                  </label>

                  {connectModalSource === "google_play" && (
                    <label>
                      Package Name (Optional)
                      <input
                        type="text"
                        placeholder="Leave blank to use server package (e.g. com.subsense.app)"
                        value={connectInputPackage}
                        onChange={(e) => setConnectInputPackage(e.target.value)}
                      />
                    </label>
                  )}
                </div>

                {connectError && (
                  <div className="source-error-notice" style={{ marginTop: "10px" }}>
                    <strong>Verification Failed:</strong> {connectError}
                  </div>
                )}

                <div className="source-modal-footer">
                  <button
                    type="button"
                    className="settings-secondary"
                    onClick={() => setConnectModalSource(null)}
                    disabled={connectBusy}
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    className="settings-primary"
                    disabled={connectBusy || !connectInputToken.trim()}
                  >
                    {connectBusy ? "Verifying with API..." : "Verify & Link Subscription"}
                  </button>
                </div>
              </div>
            </form>
          </div>
        </div>
      )}
    </section>
  );
}
