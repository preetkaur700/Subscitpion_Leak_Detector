import { useEffect, useRef, useState } from "react";
import { Link, useOutletContext, useSearchParams } from "react-router-dom";
import {
  FaCheckCircle,
  FaClock,
  FaEnvelope,
  FaExclamationTriangle,
  FaPalette,
  FaSyncAlt,
  FaUser,
  FaBell,
  FaChartBar,
  FaCreditCard,
  FaGooglePlay,
  FaApple,
  FaLink,
  FaTimes,
  FaLayerGroup,
} from "react-icons/fa";
import { FiMoon, FiSun } from "react-icons/fi";
import { LuUserRound, LuCable, LuSlidersHorizontal } from "react-icons/lu";
import { LuShieldCheck, LuMonitorSmartphone, LuKeyRound, LuLogOut, LuClock3, LuCircleCheck, LuCircleX, LuCircleHelp, LuShieldAlert, LuEye, LuEyeOff, LuDownload, LuSmartphone, LuX } from "react-icons/lu";
import { SiGooglepay, SiPaytm, SiPhonepe } from "react-icons/si";
import {
  checkPushSubscription,
  getPushPreference,
  subscribeToPush,
  unsubscribeFromPush,
  sendTestPush,
} from "../services/pushNotificationService";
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
  changePassword,
  logoutUser,
  getTwoFactorStatus,
  startTwoFactorSetup,
  verifyTwoFactorSetup,
  disableTwoFactor,
  verifyTwoFactorDisable,
  resendTwoFactorCode,
  getSourcePreferences,
} from "../services/authApi";
import { getSelectedUpiStatuses } from "../services/upiApi";
import { getUpiAuthorizationState, isUpiSyncUnavailable, UPI_SOURCE_PROVIDERS } from "../services/upiApiContract";
import AddCurrencyModal from "../components/dashboard/AddCurrencyModal";
import { getDashboard } from "../services/dashboardApi";
import { getSubscriptions } from "../services/subscriptionService";
import { SUPPORTED_BASE_CURRENCIES, normalizeCurrency } from "../utils/currency";
import { useCurrency } from "../context/CurrencyContext";
import { useTheme } from "../context/ThemeContext";
import { openGmailSafely, buildGmailInboxUrl } from "../utils/gmailUrlHelper";
import { getSmsImports } from "../services/smsApi";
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

function SettingsCard({ icon, title, children, danger, description }) {
  return (
    <section className={`settings-card ${danger ? "settings-card-danger" : ""}`}>
      <h2>
        <span>{icon}</span>
        {title}
      </h2>
      {description && <p className="settings-card-subtitle">{description}</p>}
      <div className="settings-card-body">{children}</div>
    </section>
  );
}

function PreferenceToggle({ icon, title, description, enabled = false, unavailable = false, onChange, disabled = false }) {
  return (
    <div className={`preference-option ${unavailable ? "is-unavailable" : ""}`}>
      <span className="preference-option-icon" aria-hidden="true">{icon}</span>
      <span className="preference-option-copy">
        <b>{title}</b>
        <small>{description}</small>
      </span>
      <button
        type="button"
        className={`preference-switch ${enabled ? "is-on" : ""}`}
        role="switch"
        aria-checked={enabled}
        aria-label={title}
        disabled={disabled || unavailable}
        onClick={onChange}
      >
        <span />
      </button>
      {unavailable && <small className="preference-unavailable-label">Unavailable</small>}
    </div>
  );
}

function PasswordField({ id, label, autoComplete, value, onChange, visible, onToggle }) {
  return (
    <div className="settings-field account-password-field">
      <label htmlFor={id}>{label}</label>
      <div className="account-password-input-wrap">
        <input id={id} type={visible ? "text" : "password"} autoComplete={autoComplete} value={value} onChange={onChange} required />
        <button type="button" className="account-password-visibility" onClick={onToggle} aria-label={`${visible ? "Hide" : "Show"} ${label.toLowerCase()}`} title={`${visible ? "Hide" : "Show"} password`}>
          {visible ? <LuEyeOff aria-hidden="true" /> : <LuEye aria-hidden="true" />}
        </button>
      </div>
    </div>
  );
}

export default function Settings() {
  const [searchParams, setSearchParams] = useSearchParams();
  const autoSetupStarted = useRef(false);
  const outletCtx = useOutletContext() || {};
  const {
    dashboard,
    refreshDashboard = () => {},
    selectedAccount,
    onSelectAccount,
    selectedCurrency,
    onSelectCurrency,
  } = outletCtx;
  const user = dashboard?.user || {};
  const { baseCurrency, changeCurrency, currencies = {} } = useCurrency();
  const { theme, setTheme } = useTheme();
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [activeTab, setActiveTab] = useState("account");
  const [name, setName] = useState(user.name || "");
  const [gmail, setGmail] = useState(null);
  const currentCurrency = normalizeCurrency(
    baseCurrency || selectedCurrency || dashboard?.fx_metadata?.base_currency || "INR"
  );

  useEffect(() => {
    if (user.name) {
      setName(user.name);
    }
  }, [user.name]);
  const [busy, setBusy] = useState(false);
  const [accountSecurity, setAccountSecurity] = useState(null);
  const [sessions, setSessions] = useState([]);
  const [securityLoading, setSecurityLoading] = useState(true);
  const [securityError, setSecurityError] = useState("");
  const [securityBusy, setSecurityBusy] = useState(false);
  const [securityMessage, setSecurityMessage] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrentPassword, setShowCurrentPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [twoFactorStatus, setTwoFactorStatus] = useState(null);
  const [twoFactorDialog, setTwoFactorDialog] = useState("");
  const [twoFactorSetup, setTwoFactorSetup] = useState(null);
  const [twoFactorSetupCode, setTwoFactorSetupCode] = useState("");
  const [twoFactorChallenge, setTwoFactorChallenge] = useState("");
  const [twoFactorResendWait, setTwoFactorResendWait] = useState(0);
  const [twoFactorCode, setTwoFactorCode] = useState("");
  const [twoFactorPassword, setTwoFactorPassword] = useState("");
  const [twoFactorBusy, setTwoFactorBusy] = useState(false);
  const [twoFactorMessage, setTwoFactorMessage] = useState("");
  const [notice, setNotice] = useState("");
  const [pushStatus, setPushStatus] = useState({ supported: false, subscribed: false, permission: "default" });
  const [pushBusy, setPushBusy] = useState(false);
  const [pushMessage, setPushMessage] = useState("");
  const [pushPreferenceLoading, setPushPreferenceLoading] = useState(true);
  const [pushPreferenceError, setPushPreferenceError] = useState("");

  async function refreshAccountSecurity() {
    setSecurityLoading(true);
    try {
      const [security, activeSessions, twoFactor] = await Promise.all([getAccountSecurity(), getActiveSessions(), getTwoFactorStatus()]);
      setAccountSecurity(security.account || null);
      setSessions(activeSessions.sessions || []);
      setTwoFactorStatus({ enabled: Boolean(twoFactor.enabled) });
      setSecurityError("");
    } catch (err) {
      setSecurityError(err.message || "Unable to load account security details.");
    } finally {
      setSecurityLoading(false);
    }
  }

  useEffect(() => { refreshAccountSecurity(); }, []);

  useEffect(() => {
    if (twoFactorResendWait <= 0) return undefined;
    const timer = window.setInterval(() => setTwoFactorResendWait((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [twoFactorResendWait > 0]);

  async function submitPasswordChange(event) {
    event.preventDefault();
    setSecurityMessage("");
    if (newPassword !== confirmPassword) {
      setSecurityMessage("The new password and confirmation do not match.");
      return;
    }
    setSecurityBusy(true);
    try {
      const result = await changePassword(currentPassword, newPassword);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setSecurityMessage(result.message || "Password changed successfully.");
      await refreshAccountSecurity();
    } catch (err) {
      setSecurityMessage(err.message || "Unable to change password.");
    } finally {
      setSecurityBusy(false);
    }
  }

  async function handleStartTwoFactor() {
    setTwoFactorBusy(true); setTwoFactorMessage("");
    try {
      const result = await startTwoFactorSetup();
      setTwoFactorSetup(result); setTwoFactorChallenge(result.challenge || ""); setTwoFactorResendWait(result.resend_after_seconds || 60); setTwoFactorSetupCode(""); setTwoFactorDialog("setup");
      setTwoFactorMessage(result.delivery_failed ? result.message || "We couldn't deliver the code. Resend it when the timer ends." : "");
    } catch (err) { setTwoFactorMessage(err.message || "Unable to send a verification code."); }
    finally { setTwoFactorBusy(false); }
  }

  useEffect(() => {
    if (searchParams.get("setupTwoFactor") !== "1" || securityLoading || !twoFactorStatus || autoSetupStarted.current) return;
    autoSetupStarted.current = true;
    setSearchParams((current) => {
      current.delete("setupTwoFactor");
      return current;
    }, { replace: true });
    if (twoFactorStatus.enabled) {
      setTwoFactorMessage("Two-factor authentication is already enabled.");
      return;
    }
    handleStartTwoFactor();
  }, [searchParams, setSearchParams, securityLoading, twoFactorStatus]);

  async function handleVerifyTwoFactorSetup(event) {
    event.preventDefault(); setTwoFactorBusy(true); setTwoFactorMessage("");
    try {
      await verifyTwoFactorSetup(twoFactorChallenge, twoFactorSetupCode.trim());
      setTwoFactorStatus({ enabled: true });
      setTwoFactorDialog(""); setTwoFactorSetup(null); setTwoFactorSetupCode(""); setTwoFactorChallenge("");
      await refreshAccountSecurity();
    } catch (err) { setTwoFactorMessage(err.message || "That code could not be verified."); }
    finally { setTwoFactorBusy(false); }
  }

  async function handleTwoFactorProofAction() {
    setTwoFactorBusy(true); setTwoFactorMessage("");
    try {
      const result = await disableTwoFactor(twoFactorPassword);
      setTwoFactorChallenge(result.challenge || ""); setTwoFactorResendWait(result.resend_after_seconds || 60);
      setTwoFactorDialog("disable-otp"); setTwoFactorPassword(""); setTwoFactorCode("");
      setTwoFactorMessage(result.delivery_failed ? result.message || "We couldn't deliver the code. Resend it when the timer ends." : "");
    } catch (err) { setTwoFactorMessage(err.message || "Unable to send a verification code."); }
    finally { setTwoFactorBusy(false); }
  }

  async function handleVerifyTwoFactorDisable(event) {
    event.preventDefault(); setTwoFactorBusy(true); setTwoFactorMessage("");
    try {
      await verifyTwoFactorDisable(twoFactorChallenge, twoFactorCode.trim());
      setTwoFactorStatus({ enabled: false });
      setTwoFactorDialog(""); setTwoFactorChallenge(""); setTwoFactorCode("");
      setSecurityMessage("Email OTP two-factor authentication disabled.");
      await refreshAccountSecurity();
    } catch (err) { setTwoFactorMessage(err.message || "Unable to verify the email code."); }
    finally { setTwoFactorBusy(false); }
  }

  async function handleResendSettingsOtp() {
    if (!twoFactorChallenge || twoFactorResendWait > 0 || twoFactorBusy) return;
    setTwoFactorBusy(true); setTwoFactorMessage("");
    try {
      const result = await resendTwoFactorCode(twoFactorChallenge);
      setTwoFactorResendWait(result.resend_after_seconds || 60);
      if (result.delivery_failed) setTwoFactorMessage(result.message || "We couldn't deliver a new code.");
      else setTwoFactorMessage("A new verification code was sent.");
    } catch (err) { setTwoFactorMessage(err.message || "Unable to resend the code."); }
    finally { setTwoFactorBusy(false); }
  }

  function closeTwoFactorDialog() {
    setTwoFactorDialog(""); setTwoFactorSetup(null); setTwoFactorSetupCode("");
    setTwoFactorChallenge(""); setTwoFactorCode(""); setTwoFactorPassword(""); setTwoFactorMessage(""); setTwoFactorResendWait(0);
  }

  async function handleRevokeSession(session) {
    if (!window.confirm(`Sign out ${session.device_name || "this device"}?`)) return;
    setSecurityBusy(true);
    setSecurityMessage("");
    try {
      await revokeSession(session.id);
      setSessions((items) => items.filter((item) => item.id !== session.id));
      setSecurityMessage("Session signed out.");
    } catch (err) {
      setSecurityMessage(err.message || "Unable to sign out this session.");
    } finally {
      setSecurityBusy(false);
    }
  }

  async function handleLogoutAllSessions() {
    if (!window.confirm("Sign out of SubSense AI on all devices, including this one?")) return;
    setSecurityBusy(true);
    try {
      await logoutAllSessions();
      await logoutUser({ redirectUrl: "/login" });
    } catch (err) {
      setSecurityMessage(err.message || "Unable to sign out of all devices.");
      setSecurityBusy(false);
    }
  }

  async function refreshPushStatus() {
    setPushPreferenceLoading(true);
    setPushPreferenceError("");
    try {
      const [browserStatus, preferenceEnabled] = await Promise.all([checkPushSubscription(), getPushPreference()]);
      setPushStatus({ ...browserStatus, subscribed: Boolean(browserStatus.subscribed && preferenceEnabled) });
    } catch (error) {
      setPushPreferenceError(error.message || "Could not load browser notification settings.");
      throw error;
    } finally {
      setPushPreferenceLoading(false);
    }
  }

  useEffect(() => { refreshPushStatus().catch(() => {}); }, []);

  async function handleTogglePush() {
    setPushBusy(true);
    setPushMessage("");
    try {
      if (pushStatus.subscribed) {
        await unsubscribeFromPush();
        await refreshPushStatus();
        setPushMessage("Browser push notifications disabled.");
      } else {
        await subscribeToPush();
        await refreshPushStatus();
        setPushMessage("Browser push notifications enabled! You will receive alerts for renewals and price hikes.");
      }
    } catch (err) {
      await refreshPushStatus().catch(() => {});
      setPushMessage(err.message);
    } finally {
      setPushBusy(false);
    }
  }

  async function handleTestPush() {
    setPushBusy(true);
    try {
      await sendTestPush();
      setPushMessage("Test notification sent! Check your desktop notifications.");
    } catch (err) {
      setPushMessage(err.message);
    } finally {
      setPushBusy(false);
    }
  }

  const [sourceStatuses, setSourceStatuses] = useState([]);
  const [selectedSources, setSelectedSources] = useState([]);
  const [smsImportedCount, setSmsImportedCount] = useState(0);
  const [sourceLoading, setSourceLoading] = useState(false);
  const [connectModalSource, setConnectModalSource] = useState(null);
  const [connectInputToken, setConnectInputToken] = useState("");
  const [connectInputPackage, setConnectInputPackage] = useState("");
  const [connectBusy, setConnectBusy] = useState(false);
  const [connectError, setConnectError] = useState("");
  const [upiStatuses, setUpiStatuses] = useState([]);
  const [upiStatusError, setUpiStatusError] = useState("");
  const [upiStatusLoading, setUpiStatusLoading] = useState(false);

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

  const refreshUpiStatuses = async () => {
    setUpiStatusLoading(true);
    try {
      const preferences = await getSourcePreferences();
      const sources = preferences.sources || [];
      setSelectedSources(sources);
      const statuses = await getSelectedUpiStatuses(sources);
      setUpiStatuses(statuses);
      setUpiStatusError("");
    } catch (err) {
      setUpiStatusError(err.message || "Unable to load UPI provider status.");
    } finally {
      setUpiStatusLoading(false);
    }
  };

  useEffect(() => {
    refreshGmailStatus();
    refreshSourceStatuses();
    refreshUpiStatuses();
    getSmsImports().then((result) => setSmsImportedCount((result.imports || result.data || []).filter((item) => item.status === "confirmed").length)).catch(() => {});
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
      await updateProfile(name);
      await refreshDashboard();
      setNotice("Profile saved successfully.");
    } catch (e) {
      setNotice(e.message);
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
  const upiIconBySource = { upi_google_pay: SiGooglepay, upi_phonepe: SiPhonepe, upi_paytm: SiPaytm };
  const upiAuthorizationLabels = {
    authorization_pending: "Authorization pending",
    connected: "Connected",
    revoked: "Revoked",
    status_unavailable: "Status unavailable",
    not_connected: "Not connected",
  };
  const selectedUpiSources = selectedSources.filter((source) => UPI_SOURCE_PROVIDERS[source]);

  return (
    <section className="dashboard-section settings-page">
      <header className="settings-heading">
        <div>
          <p>SETTINGS</p>
          <h1>Settings</h1>
          <span>Manage your profile, integrations and application preferences.</span>
        </div>
      </header>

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
            onClick={() => setActiveTab(tab)}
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
                (name || user.email || "U").charAt(0).toUpperCase()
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
              value={name}
              onChange={(e) => setName(e.target.value)}
              maxLength="120"
            />
          </label>
          <div className="settings-field">
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "6px" }}>
              <span style={{ fontSize: "12px", fontWeight: "600", color: "var(--theme-text)" }}>Base currency</span>
              <button
                type="button"
                onClick={() => setIsAddModalOpen(true)}
                style={{
                  background: "transparent",
                  border: "none",
                  color: "var(--theme-primary)",
                  cursor: "pointer",
                  fontSize: "12px",
                  fontWeight: "600",
                }}
              >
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
          <div className={`account-verification ${!accountSecurity ? "is-unavailable" : accountSecurity.email_verified ? "is-verified" : "is-unverified"}`}>
            {!accountSecurity ? <LuCircleHelp /> : accountSecurity.email_verified ? <LuCircleCheck /> : <LuCircleX />}
            <span><b>{securityLoading ? "Checking email status…" : !accountSecurity ? "Verification status unavailable" : accountSecurity.email_verified ? "Email verified" : "Email not verified"}</b><small>{user.email || "Registered email"}</small></span>
          </div>
          {securityLoading ? <p className="account-muted">Loading security options…</p> : accountSecurity?.has_password ? (
            <details className="account-disclosure">
              <summary><LuKeyRound /> Change password</summary>
              <form className="account-password-form" onSubmit={submitPasswordChange}>
                <PasswordField id="current-password" label="Current password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} visible={showCurrentPassword} onToggle={() => setShowCurrentPassword((visible) => !visible)} />
                <PasswordField id="new-password" label="New password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} visible={showNewPassword} onToggle={() => setShowNewPassword((visible) => !visible)} />
                <PasswordField id="confirm-new-password" label="Confirm new password" autoComplete="new-password" value={confirmPassword} onChange={(e) => setConfirmPassword(e.target.value)} visible={showConfirmPassword} onToggle={() => setShowConfirmPassword((visible) => !visible)} />
                <div className="account-password-actions"><button className="settings-primary" disabled={securityBusy}>Update password</button><Link to="/forgot-password">Forgot password?</Link></div>
              </form>
            </details>
          ) : accountSecurity?.google_sign_in ? (
            <div className="account-provider-note"><b>Google sign-in account</b><span>Password management is handled by Google for this account.</span></div>
          ) : <p className="account-muted">Password settings are unavailable for this account.</p>}
          <div className="account-2fa-card">
            <div className="account-2fa-copy"><span className="account-2fa-icon"><LuShieldAlert /></span><span><b>Email OTP two-factor authentication: {twoFactorStatus ? (twoFactorStatus.enabled ? "Enabled" : "Disabled") : "Checking"}</b><small>{twoFactorStatus?.enabled ? "A one-time verification code is sent to your registered email at sign-in." : "Add a one-time email code after your password when signing in."}</small></span></div>
            {securityLoading ? <span className="account-muted">Checking…</span> : !twoFactorStatus ? <button type="button" className="settings-secondary" onClick={refreshAccountSecurity}>Retry loading status</button> : twoFactorStatus.enabled ? (
              <div className="account-2fa-actions">{accountSecurity?.has_password ? <button type="button" className="settings-danger-outline" disabled={twoFactorBusy} onClick={() => { setTwoFactorCode(""); setTwoFactorPassword(""); setTwoFactorMessage(""); setTwoFactorDialog("disable"); }}>Disable Email OTP 2FA</button> : <a className="settings-secondary" href="mailto:support@subsense.ai?subject=SubSense%20AI%20security%20settings">Contact support to change 2FA</a>}</div>
            ) : <button type="button" className="settings-primary" disabled={twoFactorBusy} onClick={handleStartTwoFactor}>{twoFactorBusy ? "Sending code…" : "Enable Email OTP 2FA"}</button>}
            {twoFactorMessage && !twoFactorDialog && <small className="account-2fa-message" role="status">{twoFactorMessage}</small>}
          </div>
        </SettingsCard>

        <SettingsCard icon={<LuMonitorSmartphone />} title="Active Sessions">
          <p className="settings-help account-section-help">Signed-in devices and their most recent activity.</p>
          <details className="account-disclosure account-session-disclosure">
            <summary>{securityLoading ? "Loading active sessions…" : securityError ? "Session details unavailable" : `View active sessions (${sessions.length})`}</summary>
          {securityLoading ? <p className="account-muted">Loading active sessions…</p> : securityError ? (
            <div className="account-load-error"><span>Account security details could not be loaded.</span><button type="button" onClick={refreshAccountSecurity}>Try again</button></div>
          ) : sessions.length ? (
              <div className="account-session-list">
                {sessions.map((session) => (
                  <article className={`account-session ${session.current ? "is-current" : ""}`} key={session.id}>
                    <div className="account-session-icon"><LuMonitorSmartphone /></div>
                    <div className="account-session-info">
                      <div className="account-session-title"><b>{session.device_name || "Device name unavailable"}</b>{session.current && <span>Current device</span>}</div>
                      <small><LuClock3 /> Session started {formatAccountTimestamp(session.created_at)}</small>
                      <small><LuClock3 /> Last active {formatAccountTimestamp(session.last_used_at)}</small>
                    </div>
                    {!session.current && <button type="button" className="account-revoke-action" disabled={securityBusy} onClick={() => handleRevokeSession(session)}>Sign out</button>}
                  </article>
                ))}
                {!sessions.some((session) => session.current) && <p className="account-muted">The current device could not be identified from the active session data.</p>}
              </div>
            ) : <p className="account-muted">No active sessions were returned by the server.</p>}
          </details>
          <div className="account-sessions-footer">
            <span>Session details come from active sign-in records.</span>
            <button type="button" className="settings-danger-outline" disabled={securityBusy || securityLoading || sessions.length === 0} onClick={handleLogoutAllSessions}><LuLogOut /> Sign out all devices</button>
          </div>
        </SettingsCard>
        {securityMessage && <p className="account-security-message" role="status">{securityMessage}</p>}
      </div>
      </div>

      <div hidden={activeTab !== "integrations"} className="settings-tab-panel" id="settings-panel-integrations" role="tabpanel" aria-labelledby="settings-tab-integrations">
      <div className="settings-grid settings-integrations-grid">
        {/* Connected Sources Hub (Phase 3 Multi-Source Integrations) */}
        <SettingsCard icon={<FaLink />} title="Connected subscription sources">
          <p className="settings-help" style={{ marginTop: 0 }}>
            Connect real subscription sources to detect and reconcile leaks across your accounts.
            Only officially configured integrations with valid credentials can synchronize data.
          </p>

          <div className="connected-sources-grid">
            {sourceStatuses.filter((src) => !["google_play", "apple_app_store"].includes(src.source)).map((src) => {
              const isSrcConnected = src.status === "connected" || src.source === "manual";
              const isSrcNotConfigured = src.status === "not_configured";
              const isSrcError = src.status === "error";

              let brandIcon = <FaEnvelope />;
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
                        <h4>{src.name}</h4>
                        <p>{src.display_title || src.name}</p>
                      </div>
                    </div>

                    <div>
                      {isSrcConnected && (
                        <span className="source-status-badge connected">
                          <FaCheckCircle /> {src.source === "manual" ? "Available" : "Connected"}
                        </span>
                      )}
                      {src.status === "not_connected" && (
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
                    <div>{src.description}</div>

                    {isSrcConnected && (
                      <div className="source-meta-row">
                        {src.account_identifier && (
                          <div className="source-meta-item">
                            Account / Identifier: <strong>{src.account_identifier}</strong>
                          </div>
                        )}
                        <div className="source-meta-item">
                          Active Subscriptions: <strong>{src.active_subscriptions_count}</strong>
                        </div>
                        {src.last_synced_at && (
                          <div className="source-meta-item">
                            Last Synced: <strong>{time(src.last_synced_at)}</strong>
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
                    {src.source === "gmail" && (
                      <>
                        {isSrcConnected ? (
                          <>
                            <button
                              type="button"
                              className="settings-primary"
                              style={{ padding: "0.35rem 0.75rem", fontSize: "0.82rem" }}
                              disabled={busy}
                              onClick={sync}
                            >
                              <FaSyncAlt className={busy ? "ask-ai-spin" : ""} /> Manual Sync
                            </button>
                            <button
                              type="button"
                              className="settings-secondary"
                              style={{ padding: "0.35rem 0.75rem", fontSize: "0.82rem" }}
                              onClick={connect}
                            >
                              Reconnect
                            </button>
                            <button
                              type="button"
                              className="settings-danger-outline"
                              style={{ padding: "0.35rem 0.75rem", fontSize: "0.82rem" }}
                              disabled={busy}
                              onClick={() => disconnect()}
                            >
                              Disconnect
                            </button>
                          </>
                        ) : isSrcNotConfigured ? null : (
                          <button
                            type="button"
                            className="settings-primary"
                            style={{ padding: "0.35rem 0.75rem", fontSize: "0.82rem" }}
                            onClick={connect}
                          >
                            Connect Gmail
                          </button>
                        )}
                      </>
                    )}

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

                    {src.source === "manual" && (
                      <small style={{ color: "var(--theme-muted, #8B8498)" }}>
                        Always available for direct entries
                      </small>
                    )}
                  </div>
                </div>
              );
            })}
            {selectedUpiSources.map((source) => {
              const descriptor = UPI_SOURCE_PROVIDERS[source];
              const item = upiStatuses.find((entry) => entry.provider?.id === descriptor.id);
              const statusError = item?.error || (upiStatusError ? new Error(upiStatusError) : null);
              const authorizationState = getUpiAuthorizationState(item?.connection, statusError || (!item && !upiStatusLoading ? new Error("Provider status was not returned.") : null));
              const syncUnavailable = isUpiSyncUnavailable(item?.provider);
              const Icon = upiIconBySource[source];
              const providerName = item?.provider?.name || descriptor.name;
              const statusLabel = upiAuthorizationLabels[authorizationState];

              return (
                <div className="source-integration-card upi-source-integration-card" key={source}>
                  <div className="source-integration-header">
                    <div className="source-brand-info">
                      <div className="source-brand-icon icon-upi"><Icon /></div>
                      <div className="source-brand-titles">
                        <h4>{providerName}</h4>
                        <p>UPI transaction source</p>
                      </div>
                    </div>
                    <span className="upi-settings-badge is-selected">Selected</span>
                  </div>
                  <div className="source-integration-body">
                    <div>Provider connection status is loaded from the authenticated UPI status endpoint.</div>
                    <div className="upi-settings-statuses" aria-live="polite">
                      <span className={`upi-settings-badge status-${authorizationState}`}>{statusLabel}</span>
                      {syncUnavailable === true && <span className="upi-settings-badge sync-unavailable">Sync unavailable</span>}
                      {syncUnavailable === null && <span className="upi-settings-badge sync-unavailable">Sync status unavailable</span>}
                      {upiStatusLoading && !item && <span className="upi-settings-muted">Checking provider status…</span>}
                    </div>
                    {statusError && <div className="upi-settings-error" role="status">{statusError.message || "Unable to load provider status."}</div>}
                  </div>
                </div>
              );
            })}
            {upiStatusError && selectedUpiSources.length === 0 && (
              <p className="upi-settings-error" role="status">{upiStatusError}</p>
            )}
          </div>
        </SettingsCard>

        <SettingsCard icon={<LuSmartphone />} title="SMS imports">
          <p className="settings-help"><strong>{smsImportedCount ? `Imported · ${smsImportedCount} successful import${smsImportedCount === 1 ? "" : "s"}` : "Not imported"}</strong>. SMS messages and screenshots are reviewed before anything is saved.</p>
          <Link className="settings-primary" to="/import-sms">Import SMS or screenshot</Link>
        </SettingsCard>
        <SettingsCard icon={<FaLayerGroup />} title="Source preferences">
          <p className="settings-help">Selected sources: {selectedSources.length ? selectedSources.map((source) => source.toUpperCase()).join(", ") : "None selected"}. Gmail connection and SMS import status are tracked separately.</p>
          <Link className="settings-primary" to="/manage-data-sources">Manage data sources</Link>
          <p className="settings-help">Manual subscription entry remains available anytime from your subscriptions.</p>
        </SettingsCard>

        {/* Gmail Connection & Background Sync */}
        <SettingsCard icon={<FaEnvelope />} title="Gmail synchronization">
          <div className="gmail-sync-box">
            <div className="gmail-status-header">
              <div>
                <span className={`gmail-connection-pill ${isConnected ? "connected" : "disconnected"}`}>
                  {isConnected ? "● Connected" : "● Disconnected"}
                </span>
                <b>{isConnected ? (gmail?.email || gmail?.gmail_email || "Connected") : "No Gmail connected"}</b>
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
                  <span className="sync-badge sync-badge-active">
                    <FaCheckCircle /> Auto-sync active
                  </span>
                ) : (
                  <span className="sync-badge sync-badge-idle">
                    ○ Idle
                  </span>
                )}
              </div>
            </div>

            {/* Sync Schedule & Identity Details Grid */}
            <div className="gmail-sync-details">
              <div className="sync-detail-item">
                <span className="sync-detail-label">Signed-in account</span>
                <strong className="sync-detail-value">
                  {user.email || localStorage.getItem("email") || "—"}
                </strong>
              </div>
              <div className="sync-detail-item">
                <span className="sync-detail-label">Gmail connection</span>
                <strong className="sync-detail-value">
                  {isConnected
                    ? gmail?.active_account || gmail?.email || gmail?.gmail_email || "Connected"
                    : "Not connected"}
                </strong>
              </div>
              <div className="sync-detail-item">
                <span className="sync-detail-label">Last synced</span>
                <strong className="sync-detail-value">{time(gmail?.last_synced_at)}</strong>
              </div>
              <div className="sync-detail-item">
                <span className="sync-detail-label">Next sync</span>
                <strong className="sync-detail-value">
                  {formatNextSync(gmail?.next_sync_at, isConnected)}
                </strong>
              </div>
              <div className="sync-detail-item">
                <span className="sync-detail-label">Sync frequency</span>
                <strong className="sync-detail-value">
                  Every {gmail?.sync_interval_minutes || 60} minutes
                </strong>
              </div>
              <div className="sync-detail-item">
                <span className="sync-detail-label">Sync status</span>
                <strong className="sync-detail-value capitalize">
                  {syncStatus === "auth_expired"
                    ? "Authorization expired"
                    : syncStatus === "active"
                    ? "Healthy (Automatic)"
                    : syncStatus}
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

          {(dashboard?.available_accounts?.length > 0 || (gmail?.accounts && gmail.accounts.length > 0)) && (
            <div className="settings-field integration-active-account-selector">
              <label htmlFor="gmail-account-scope">
                Active Gmail account view
              </label>
              <select
                id="gmail-account-scope"
                value={selectedAccount || dashboard?.active_account || gmail?.active_account || gmail?.email || ""}
                disabled={busy}
                onChange={async (event) => {
                  const nextAcc = event.target.value;
                  if (nextAcc === "all") {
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
                  } else {
                    await switchAccount(nextAcc);
                  }
                }}
                aria-label="Select Gmail account for application data"
              >
                <option value="all">All accounts</option>
                {(dashboard?.available_accounts?.length
                  ? dashboard.available_accounts
                  : (gmail?.accounts || [])
                ).map((account) => (
                  <option key={account.id || account.email} value={account.email}>
                    {account.email}{account.sync_status === "disconnected" ? " (Disconnected — historical)" : ""}
                  </option>
                ))}
              </select>
            </div>
          )}

          {gmail?.accounts && gmail.accounts.length > 0 && (
            <div className="connected-accounts-section integration-connected-accounts">
              <h4 className="integration-connected-accounts-title">Connected Gmail Accounts</h4>
              <div className="integration-account-grid">
                {gmail.accounts.map((acc) => (
                  <div className="integration-account-row" key={acc.id || acc.email}>
                    <div className="integration-account-main">
                      <span className={`integration-account-status ${acc.sync_status === "auth_expired" ? "is-warning" : acc.is_active ? "is-active" : "is-inactive"}`}>
                        {acc.sync_status === "auth_expired"
                          ? "⚠️ Re-auth required"
                          : acc.is_active
                          ? "● Active"
                          : "○ Inactive"}
                      </span>
                      <strong className="integration-account-email">{acc.email}</strong>
                      {acc.last_synced_at && (
                        <small className="integration-account-last-sync">
                          (Last synced: {time(acc.last_synced_at)})
                        </small>
                      )}
                    </div>
                    <div className="integration-account-actions">
                      {acc.sync_status === "auth_expired" ? (
                        <button
                          type="button"
                          className="settings-primary"
                          style={{ padding: "0.25rem 0.6rem", fontSize: "0.8rem" }}
                          disabled={busy}
                          onClick={connect}
                        >
                          Reconnect
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="settings-secondary"
                          style={{ padding: "0.25rem 0.6rem", fontSize: "0.8rem" }}
                          disabled={busy}
                          onClick={async () => {
                            setBusy(true);
                            try {
                              const res = await syncGmailSubscriptions(acc.email);
                              await refreshDashboard();
                              await refreshGmailStatus();
                              setNotice(`Synchronized ${acc.email}: ${res.new_payments ?? 0} new payment(s) detected.`);
                            } catch (err) {
                              setNotice(err.message || `Failed to sync ${acc.email}`);
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          Sync
                        </button>
                      )}
                      <button
                        type="button"
                        className="settings-secondary"
                        style={{ padding: "0.25rem 0.6rem", fontSize: "0.8rem" }}
                        onClick={(e) => openGmailSafely(buildGmailInboxUrl(acc.email), e)}
                        title={`Open Gmail inbox for ${acc.email}`}
                      >
                        View Gmail
                      </button>
                      {!acc.is_active && acc.sync_status !== "auth_expired" && (
                        <button
                          type="button"
                          className="settings-secondary"
                          style={{ padding: "0.25rem 0.6rem", fontSize: "0.8rem" }}
                          disabled={busy}
                          onClick={() => switchAccount(acc.email)}
                        >
                          Make Active
                        </button>
                      )}
                      <button
                        type="button"
                        className="settings-danger-outline"
                        style={{ padding: "0.25rem 0.6rem", fontSize: "0.8rem" }}
                        disabled={busy}
                        onClick={() => disconnect(acc.email)}
                      >
                        Disconnect
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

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
                  {busy ? "Scanning Gmail..." : "Manual sync"}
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

        {/* Browser Push Notifications */}
        <SettingsCard icon={<FaBell />} title="Browser push notifications">
          <div className="integration-push-layout">
            <p className="settings-help integration-push-description">
              Receive instant desktop alerts for upcoming subscription renewals, stealth price increases, and potential leaks even when SubSense AI is closed.
            </p>
            <div className="integration-push-status">
              <strong>
                Push alerts: {pushStatus.subscribed ? "Enabled" : "Disabled"}
              </strong>
              <small>
                {pushStatus.permission === "denied"
                  ? "Permission blocked in browser settings. Please allow notifications in site settings."
                  : pushStatus.subscribed
                  ? "Active and listening for renewal alerts"
                  : "Not currently receiving browser push alerts"}
              </small>
            </div>

            <div className="integration-push-actions">
              <button
                type="button"
                className={pushStatus.subscribed ? "settings-secondary" : "settings-primary"}
                onClick={handleTogglePush}
                disabled={pushBusy || pushStatus.permission === "denied" || !pushStatus.supported}
              >
                {pushBusy
                  ? "Updating..."
                  : pushStatus.subscribed
                  ? "Disable Push"
                  : "Enable Push"}
              </button>

              {pushStatus.subscribed && (
                <button
                  type="button"
                  className="settings-secondary"
                  onClick={handleTestPush}
                  disabled={pushBusy}
                >
                  Send Test Push
                </button>
              )}
            </div>
          </div>

          {pushMessage && (
            <p className="settings-notice integration-push-message">
              {pushMessage}
            </p>
          )}
        </SettingsCard>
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

        <SettingsCard icon={<FaBell />} title="Notification Preferences" description="Choose what updates you want to receive.">
          <div className="preference-options-list">
            <PreferenceToggle icon={<FaClock />} title="Upcoming renewal reminders" description="Get notified before a subscription renews." unavailable />
            <PreferenceToggle icon={<FaChartBar />} title="Price increase alerts" description="Receive an alert when a recurring price changes." unavailable />
            <PreferenceToggle icon={<FaCreditCard />} title="Payment failure alerts" description="Get an update when a payment is declined." unavailable />
            <PreferenceToggle icon={<FaEnvelope />} title="Weekly spending summary" description="Receive a weekly overview of subscription spending." unavailable />
            <PreferenceToggle
              icon={<FaBell />}
              title="Browser push notifications"
              description={pushPreferenceError || (!pushStatus.supported ? "Web Push is not supported in this browser." : pushStatus.permission === "denied" ? "Allow notifications in this browser's site settings to enable push." : "Enable SubSense alerts on this browser.")}
              enabled={pushStatus.subscribed}
              disabled={pushBusy || pushPreferenceLoading || Boolean(pushPreferenceError) || !pushStatus.supported || pushStatus.permission === "denied"}
              unavailable={!pushStatus.supported || Boolean(pushPreferenceError) || pushStatus.permission === "denied"}
              onChange={handleTogglePush}
            />
          </div>
          {pushMessage && <p className="settings-notice preference-push-message" role="status">{pushMessage}</p>}
          <p className="preference-capability-note">The other alert categories do not have independent controls yet.</p>
        </SettingsCard>

        <SettingsCard icon={<FaCreditCard />} title="Regional Preferences" description="Set your region, currency and date/time format.">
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
            </label>
            <button type="button" className="preference-add-currency" onClick={() => setIsAddModalOpen(true)}>+ Add currency</button>
            </div>
            <label className="settings-field regional-unavailable-field">
              Date Format
              <select disabled value="unavailable" aria-describedby="regional-date-help"><option value="unavailable">Not available yet</option></select>
              <small id="regional-date-help">Date formatting follows the current app format.</small>
            </label>
            <label className="settings-field regional-unavailable-field">
              Time Zone
              <select disabled value="unavailable" aria-describedby="regional-time-help"><option value="unavailable">Not available yet</option></select>
              <small id="regional-time-help">A user-selectable time zone is not implemented.</small>
            </label>
            <label className="settings-field regional-unavailable-field">
              Number Format
              <select disabled value="unavailable" aria-describedby="regional-number-help"><option value="unavailable">Not available yet</option></select>
              <small id="regional-number-help">Number formatting follows the selected currency.</small>
            </label>
          </div>
        </SettingsCard>

        <SettingsCard icon={<LuShieldCheck />} title="Data & Privacy" description="Manage your data and account information.">
          <p className="data-privacy-explanation">Export a copy of your available payment and subscription records. Scanned-data deletion removes imported Gmail/SMS records and uploaded receipts, while leaving Gmail messages and manually entered data unchanged.</p>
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

      {twoFactorDialog && <div className="two-factor-overlay" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !twoFactorBusy) closeTwoFactorDialog(); }}>
        <section className="two-factor-modal" role="dialog" aria-modal="true" aria-labelledby="two-factor-title">
          <header><div><h2 id="two-factor-title">{twoFactorDialog === "setup" ? "Enable Email OTP 2FA" : twoFactorDialog === "disable-otp" ? "Verify It’s You" : "Disable Email OTP 2FA"}</h2><p>{twoFactorDialog === "setup" ? "Confirm your registered email address to enable one-time codes at sign-in." : twoFactorDialog === "disable-otp" ? "Enter the six-digit code we sent to your registered email." : "Confirm your password. We’ll then send an email code to confirm this change."}</p></div><button type="button" aria-label="Close" disabled={twoFactorBusy} onClick={closeTwoFactorDialog}><LuX /></button></header>
          {twoFactorDialog === "setup" && twoFactorSetup && <form onSubmit={handleVerifyTwoFactorSetup} className="two-factor-body">
            <p className="two-factor-email-hint">Code sent to {twoFactorSetup.email_hint || "your registered email"}.</p>
            <label>Six-digit verification code<input autoFocus inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}" value={twoFactorSetupCode} onChange={(event) => setTwoFactorSetupCode(event.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="000000" required /></label>
            {twoFactorMessage && <p className="two-factor-error" role="alert">{twoFactorMessage}</p>}
            <button type="button" className="two-factor-login-link" disabled={twoFactorBusy || twoFactorResendWait > 0} onClick={handleResendSettingsOtp}>{twoFactorResendWait > 0 ? `Resend code in ${twoFactorResendWait}s` : "Resend OTP"}</button>
            <footer><button type="button" className="settings-secondary" disabled={twoFactorBusy} onClick={closeTwoFactorDialog}>Cancel</button><button className="settings-primary" disabled={twoFactorBusy || twoFactorSetupCode.length !== 6}>{twoFactorBusy ? "Verifying…" : "Verify and enable"}</button></footer>
          </form>}
          {twoFactorDialog === "disable" && <form className="two-factor-body" onSubmit={(event) => { event.preventDefault(); handleTwoFactorProofAction(); }}>
            <label>Current password<input autoFocus type="password" autoComplete="current-password" value={twoFactorPassword} onChange={(event) => setTwoFactorPassword(event.target.value)} required /></label>
            {twoFactorMessage && <p className="two-factor-error" role="alert">{twoFactorMessage}</p>}
            <footer><button type="button" className="settings-secondary" disabled={twoFactorBusy} onClick={closeTwoFactorDialog}>Cancel</button><button className="settings-danger-outline" disabled={twoFactorBusy}>{twoFactorBusy ? "Sending code…" : "Continue"}</button></footer>
          </form>}
          {twoFactorDialog === "disable-otp" && <form className="two-factor-body" onSubmit={handleVerifyTwoFactorDisable}>
            <label>Six-digit verification code<input autoFocus inputMode="numeric" autoComplete="one-time-code" maxLength={6} pattern="[0-9]{6}" value={twoFactorCode} onChange={(event) => setTwoFactorCode(event.target.value.replace(/\D/g, "").slice(0, 6))} placeholder="000000" required /></label>
            {twoFactorMessage && <p className="two-factor-error" role="alert">{twoFactorMessage}</p>}
            <button type="button" className="two-factor-login-link" disabled={twoFactorBusy || twoFactorResendWait > 0} onClick={handleResendSettingsOtp}>{twoFactorResendWait > 0 ? `Resend code in ${twoFactorResendWait}s` : "Resend OTP"}</button>
            <footer><button type="button" className="settings-secondary" disabled={twoFactorBusy} onClick={closeTwoFactorDialog}>Cancel</button><button className="settings-danger-outline" disabled={twoFactorBusy || twoFactorCode.length !== 6}>{twoFactorBusy ? "Verifying…" : "Verify and disable"}</button></footer>
          </form>}
        </section>
      </div>}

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
