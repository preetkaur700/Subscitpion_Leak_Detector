import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useOutletContext } from "react-router-dom";
import {
  FiAlertCircle,
  FiArrowRight,
  FiCalendar,
  FiCheckCircle,
  FiChevronDown,
  FiCpu,
  FiCreditCard,
  FiLogOut,
  FiMail,
  FiMenu,
  FiPieChart,
  FiPlus,
  FiRefreshCw,
  FiSettings,
  FiShield,
  FiTrendingDown,
  FiTrendingUp,
  FiUpload,
} from "react-icons/fi";
import AddSubscriptionModal from "../components/dashboard/AddSubscriptionModal";
import ReceiptUploadModal from "../components/onboarding/ReceiptUploadModal";
import BankConsentModal from "../components/dashboard/BankConsentModal";
import BankAccountDetailsModal from "../components/dashboard/BankAccountDetailsModal";
import BankStatementImportModal from "../components/dashboard/BankStatementImportModal";
import CurrencySelector from "../components/dashboard/CurrencySelector";
import NotificationBell from "../components/dashboard/NotificationBell";
import MonthlySpendingLineChart from "../components/dashboard/MonthlySpendingLineChart";
import { BrandIcon } from "../components/BrandLogo";
import { useCurrency } from "../context/CurrencyContext";
import { logoutUser } from "../services/apiClient";
import {
  disconnectGmail,
  getGmailStatus,
  startGmailConnection,
  syncGmailSubscriptions,
} from "../services/gmailApi";
import { getBankAccountsAndConnections, syncBankAccount } from "../services/bankApi";
import { normalizeCurrency } from "../utils/currency";
import "../styles/dashboardSources.css";
import { getSourcePreferences } from "../services/authApi";
import { getSmsImports } from "../services/smsApi";
import {
  daysUntilCalendarDate,
  formatCalendarDate,
  parseCalendarToUtcDate,
} from "../utils/dateFormat";

const dateLabel = (value) => {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "—"
    : date.toLocaleDateString("en-IN", {
        day: "numeric",
        month: "short",
        year: "numeric",
      });
};

const MERCHANT_BADGE_PALETTE = [
  { bg: "var(--dash-light-purple)", fg: "var(--dash-purple)" },
  { bg: "var(--dash-light-green)", fg: "var(--dash-success)" },
  { bg: "var(--dash-light-orange)", fg: "var(--dash-warning)" },
  { bg: "var(--dash-soft-lavender)", fg: "var(--dash-dark-purple)" },
  { bg: "var(--dash-light-red)", fg: "var(--dash-error)" },
];

function getMerchantBadgeColors(name = "") {
  const hash = [...String(name)].reduce((acc, ch) => acc + ch.charCodeAt(0), 0);
  return MERCHANT_BADGE_PALETTE[hash % MERCHANT_BADGE_PALETTE.length];
}

function formatPaymentType(p) {
  const raw = String(p.category || p.payment_type || "").toLowerCase();
  if (raw.includes("sub")) return "Subscription";
  if (raw === "payment") return "Payment";
  return p.category || "Payment";
}

export default function DashboardMain() {
  const {
    dashboard,
    refreshDashboard,
    selectedAccount,
    selectedCurrency,
    onSelectCurrency,
    onToggleSidebar,
  } = useOutletContext();
  const navigate = useNavigate();

  const [gmailStatus, setGmailStatus] = useState({
    connected: false,
    last_synced_at: null,
    sync_status: null,
    email: null,
  });
  const [syncing, setSyncing] = useState(false);
  const [syncFeedback, setSyncFeedback] = useState(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [showReceiptModal, setShowReceiptModal] = useState(false);
  const [showBankConsentModal, setShowBankConsentModal] = useState(false);
  const [showBankDetailsModal, setShowBankDetailsModal] = useState(false);
  const [showStatementModal, setShowStatementModal] = useState(false);
  const [bankSummary, setBankSummary] = useState({ connections: [], accounts: [] });
  const [bankSyncing, setBankSyncing] = useState(false);
  const [bankSyncReport, setBankSyncReport] = useState(null);
  const [gmailDisconnecting, setGmailDisconnecting] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [selectedSources, setSelectedSources] = useState([]);
  const [smsImportCount, setSmsImportCount] = useState(0);
  const profileDropdownRef = useRef(null);

  const payments = useMemo(() => dashboard?.payment_history || [], [dashboard]);
  const subscriptionGroups = useMemo(
    () => dashboard?.subscription_groups || [],
    [dashboard]
  );
  const topCategoriesData = dashboard?.top_spending_categories;
  const topCategories = (topCategoriesData?.categories || []).slice(0, 4);
  const primaryAiInsight = dashboard?.primary_ai_insight;
  const user = dashboard?.user || {};
  const userName = user.name || user.email?.split("@")[0] || "User";
  const userEmail = user.email || "";

  const { baseCurrency, format, convert } = useCurrency();
  const currency = normalizeCurrency(
    baseCurrency ||
      selectedCurrency ||
      dashboard?.fx_metadata?.base_currency ||
      "INR"
  );

  // Close profile dropdown on outside click or Escape
  useEffect(() => {
    function handleOutside(e) {
      if (profileDropdownRef.current && !profileDropdownRef.current.contains(e.target)) {
        setProfileMenuOpen(false);
      }
    }
    function handleEsc(e) {
      if (e.key === "Escape") setProfileMenuOpen(false);
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEsc);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEsc);
    };
  }, []);

  // Helper to resolve subscription or payment amount into active display currency
  const resolveAmountInBase = useMemo(
    () => (item) => {
      if (
        item.converted_amount !== undefined &&
        item.converted_amount !== null &&
        item.base_currency === currency
      ) {
        return Number(item.converted_amount) || 0;
      }
      if (
        String(item.currency || "").toUpperCase() ===
        String(currency).toUpperCase()
      ) {
        return Number(item.amount) || 0;
      }
      if (convert) {
        const c = convert(item.amount, item.currency);
        return c !== null && !Number.isNaN(c) ? c : 0;
      }
      return Number(item.amount) || 0;
    },
    [currency, convert]
  );

  // Total Spending + Real MoM % comparison
  const { totalSpendingValue, spendingChangePct } = useMemo(() => {
    const rawSummary = dashboard?.summary || {};
    let totalSpend = 0;

    const now = new Date();
    const currentMonthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const prevMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    let currentMonthSpend = 0;
    let prevMonthSpend = 0;

    for (const p of payments) {
      const amt = resolveAmountInBase(p);
      totalSpend += amt;

      const d = new Date(p.payment_date || p.created_at);
      if (!Number.isNaN(d.getTime())) {
        if (d >= currentMonthStart) {
          currentMonthSpend += amt;
        } else if (d >= prevMonthStart && d < currentMonthStart) {
          prevMonthSpend += amt;
        }
      }
    }

    const totalValue =
      rawSummary.base_currency === currency
        ? Number(rawSummary.total_spending ?? totalSpend)
        : Math.round((totalSpend + Number.EPSILON) * 100) / 100;

    const pct =
      prevMonthSpend > 0
        ? ((currentMonthSpend - prevMonthSpend) / prevMonthSpend) * 100
        : null;

    return { totalSpendingValue: totalValue, spendingChangePct: pct };
  }, [dashboard?.summary, payments, currency, resolveAmountInBase]);

  // Upcoming Payments (STRICTLY active/confirmed subscriptions with valid upcoming billing date)
  const upcomingPayments = useMemo(() => {
    return subscriptionGroups
      .filter((s) => {
        const status = String(s.subscription_status || "").toLowerCase();
        if (["cancelled", "canceled", "expired", "inactive", "paused", "needs_verification"].includes(status)) {
          return false;
        }
        const rawDate = s.next_billing_date || s.next_renewal_date || s.renewal_date;
        if (!rawDate || !parseCalendarToUtcDate(rawDate)) return false;
        const daysLeft = daysUntilCalendarDate(rawDate);
        return daysLeft !== null && daysLeft >= 0;
      })
      .sort((a, b) => {
        const da = parseCalendarToUtcDate(a.next_billing_date || a.next_renewal_date || a.renewal_date);
        const db = parseCalendarToUtcDate(b.next_billing_date || b.next_renewal_date || b.renewal_date);
        return da - db;
      })
      .slice(0, 4);
  }, [subscriptionGroups]);

  // Latest 3 successful payments sorted newest first
  const latestThreePayments = useMemo(() => {
    return [...payments]
      .filter((p) => !p.payment_status || p.payment_status === "completed")
      .sort(
        (a, b) =>
          new Date(b.payment_date || b.created_at || 0) -
          new Date(a.payment_date || a.created_at || 0)
      )
      .slice(0, 3);
  }, [payments]);

  useEffect(() => {
    getGmailStatus()
      .then((res) => {
        if (res) setGmailStatus(res);
      })
      .catch(() =>
        setGmailStatus({ connected: false, last_synced_at: null, sync_status: null })
      );
  }, [dashboard]);

  const refreshBankSummary = () => {
    getBankAccountsAndConnections()
      .then((res) => {
        if (res) {
          setBankSummary({
            connections: res.connections || [],
            accounts: res.accounts || [],
          });
        }
      })
      .catch(() => {});
  };

  useEffect(() => {
    getSourcePreferences().then((result) => setSelectedSources(result.sources || [])).catch(() => {});
    getSmsImports().then((result) => setSmsImportCount((result.imports || result.data || []).filter((item) => item.status === "confirmed").length)).catch(() => {});
    refreshBankSummary();
  }, []);

  const isConnected = Boolean(gmailStatus.connected || dashboard?.gmail_connected);
  const isAuthExpired =
    gmailStatus.sync_status === "auth_expired" ||
    syncFeedback?.type === "auth_expired";

  async function connect() {
    try {
      const { authorizationUrl } = await startGmailConnection();
      window.location.assign(authorizationUrl);
    } catch (e) {
      setSyncFeedback({
        type: "error",
        message: e.message || "Failed to start Gmail connection.",
      });
    }
  }

  async function sync() {
    if (syncing) return;
    setSyncing(true);
    setSyncFeedback(null);
    try {
      const targetAccount = selectedAccount || dashboard?.active_account || null;
      const result = await syncGmailSubscriptions(targetAccount);
      setGmailStatus((status) => ({
        ...status,
        connected: true,
        sync_status: "active",
        last_synced_at: result.last_synced_at || new Date().toISOString(),
      }));
      await refreshDashboard();

      const newCount = result.new_payments ?? 0;
      const emailCount = result.total_emails ?? 0;
      setSyncFeedback({
        type: "success",
        message:
          newCount > 0
            ? `Synced ${newCount} new payment(s) from ${emailCount} emails.`
            : "Inbox synced. Up to date.",
      });
    } catch (error) {
      if (error.code === "AUTH_EXPIRED") {
        setSyncFeedback({
          type: "auth_expired",
          message: "Gmail authorization expired. Please reconnect.",
        });
      } else {
        setSyncFeedback({
          type: "error",
          message: error.message || "Gmail sync failed.",
        });
      }
    } finally {
      setSyncing(false);
    }
  }

  async function handleDisconnectGmail() {
    if (gmailDisconnecting) return;
    setGmailDisconnecting(true);
    try {
      await disconnectGmail(gmailStatus.email || null);
      setGmailStatus({ connected: false, last_synced_at: null, sync_status: "disconnected", email: null });
      await refreshDashboard();
    } catch (error) {
      setSyncFeedback({ type: "error", message: error.message || "Unable to disconnect Gmail." });
    } finally {
      setGmailDisconnecting(false);
    }
  }

  const activeBankConnection =
    (bankSummary.connections || []).find((c) => c.status === "Active") ||
    (bankSummary.connections || [])[0] ||
    null;
  const isBankActive = activeBankConnection?.status === "Active";
  const activeBankAccounts = (bankSummary.accounts || []).filter(
    (a) => a.status === "Active" && (!activeBankConnection || a.connection_id === activeBankConnection.id)
  );

  async function handleQuickBankSync() {
    if (!activeBankConnection || bankSyncing) return;
    setBankSyncing(true);
    setBankSyncReport(null);
    try {
      const res = await syncBankAccount({ connectionId: activeBankConnection.id });
      setBankSyncReport({
        ok: true,
        totalDatasetTransactions: res.totalDatasetTransactions ?? res.fetchedCount ?? 0,
        fetchedCount: res.fetchedCount ?? 0,
        insertedCount: res.insertedCount ?? 0,
        duplicateCount: res.duplicateCount ?? 0,
        recurringCandidatesDetected: res.recurringCandidatesDetected ?? 0,
        confirmedRecurringCount: res.confirmedRecurringCount ?? 0,
        rejectedPatternsCount: res.rejectedPatternsCount ?? 0,
        detectionErrorsCount: Array.isArray(res.detectionErrors) ? res.detectionErrors.length : 0,
        lastSyncedAt: res.lastSyncedAt || new Date().toISOString(),
        error: null,
      });
      refreshBankSummary();
      await refreshDashboard();
    } catch (error) {
      setBankSyncReport({
        ok: false,
        error: error.message || "Bank sync failed.",
      });
      setSyncFeedback({ type: "error", message: error.message || "Bank sync failed." });
    } finally {
      setBankSyncing(false);
    }
  }

  return (
    <section className="finora-dashboard" aria-label="Dashboard Overview">
      {/* 1. Dashboard Header */}
      <header className="dashboard-topbar">
        <div className="dashboard-topbar-left">
          <button
            type="button"
            className="sidebar-toggle-btn"
            onClick={onToggleSidebar}
            aria-label="Toggle navigation sidebar"
          >
            <FiMenu aria-hidden="true" />
          </button>
          <div>
            <h1 className="dashboard-page-title">Dashboard</h1>
            <p className="dashboard-page-subtitle">
              Welcome back! Here&apos;s your financial overview.
            </p>
          </div>
        </div>

        <div className="dashboard-topbar-right">
          <CurrencySelector onCurrencyChange={onSelectCurrency} />
          <NotificationBell />

          <div className="header-profile-dropdown-wrap" ref={profileDropdownRef}>
            <button
              type="button"
              className="header-user-pill"
              onClick={() => setProfileMenuOpen((prev) => !prev)}
              aria-expanded={profileMenuOpen}
              aria-haspopup="menu"
            >
              <span className="header-user-avatar" aria-hidden="true">
                {user.picture ? (
                  <img src={user.picture} alt="" />
                ) : (
                  userName.charAt(0).toUpperCase()
                )}
              </span>
              <span className="header-user-name">{userName}</span>
              <FiChevronDown className="header-user-caret" aria-hidden="true" />
            </button>

            {profileMenuOpen && (
              <div className="header-user-menu" role="menu">
                <div className="header-user-menu-info">
                  <strong>{userName}</strong>
                  {userEmail && <span>{userEmail}</span>}
                </div>
                <button
                  type="button"
                  role="menuitem"
                  className="header-user-menu-item"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    navigate("/settings");
                  }}
                >
                  <FiSettings aria-hidden="true" />
                  <span>Account &amp; Theme Settings</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="header-user-menu-item is-danger"
                  onClick={() => {
                    setProfileMenuOpen(false);
                    logoutUser();
                  }}
                >
                  <FiLogOut aria-hidden="true" />
                  <span>Logout</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      <section className="dashboard-source-hub" aria-label="Connect Data Sources">
        <div className="dashboard-source-heading">
          <div>
            <span>DATA SOURCES</span>
            <h2>Connect Data Sources</h2>
          </div>
          <Link to="/manage-data-sources">Manage sources</Link>
        </div>
        <div className="dashboard-source-grid">
          <article className="dashboard-source-card">
            <div>
              <div className="dashboard-source-card-head">
                <span className="dashboard-source-card-title">
                  <FiMail aria-hidden="true" />
                  <strong>Gmail</strong>
                </span>
                <span className={`source-status-pill ${isConnected ? "is-connected" : "is-idle"}`}>
                  {isConnected ? (isAuthExpired ? "Re-auth Required" : "Connected") : "Not Connected"}
                </span>
              </div>
              <p className="dashboard-source-meta">
                {isConnected
                  ? `${gmailStatus.email || "Mailbox linked"} · Last synced ${dateLabel(gmailStatus.last_synced_at)}`
                  : "Automatically scan subscription invoices and renewal receipts."}
              </p>
            </div>
            <div className="dashboard-source-actions">
              <button
                type="button"
                className="source-card-btn-primary"
                onClick={isConnected && !isAuthExpired ? sync : connect}
                disabled={syncing}
              >
                {isConnected && !isAuthExpired
                  ? syncing
                    ? "Syncing..."
                    : "Sync Gmail"
                  : isAuthExpired
                    ? "Reconnect Gmail"
                    : "Connect Gmail"}
              </button>
              {isConnected && (
                <button
                  type="button"
                  className="source-card-btn-danger"
                  onClick={handleDisconnectGmail}
                  disabled={gmailDisconnecting}
                >
                  {gmailDisconnecting ? "Disconnecting..." : "Disconnect"}
                </button>
              )}
            </div>
          </article>

          <article className="dashboard-source-card">
            <div>
              <div className="dashboard-source-card-head">
                <span className="dashboard-source-card-title">
                  <FiCreditCard aria-hidden="true" />
                  <strong>Bank Account</strong>
                </span>
                <span
                  className={`source-status-pill ${
                    isBankActive ? (activeBankConnection?.mode === "sandbox" ? "is-sandbox" : "is-connected") : "is-idle"
                  }`}
                >
                  {isBankActive
                    ? activeBankConnection?.mode === "sandbox"
                      ? "Connected (Sandbox)"
                      : "Connected"
                    : activeBankConnection?.status || "Not Connected"}
                </span>
              </div>
              <p className="dashboard-source-meta">
                {isBankActive
                  ? `${activeBankAccounts.filter((a) => a.is_selected).length}/${activeBankAccounts.length} account(s) selected · Last synced ${dateLabel(
                      activeBankConnection.last_synced_at
                    )}`
                  : "Authorize RBI Account Aggregator consent to detect recurring debits without bank passwords."}
              </p>
            </div>
            <div className="dashboard-source-actions">
              {!isBankActive ? (
                <>
                  <button
                    type="button"
                    className="source-card-btn-primary"
                    onClick={() => setShowBankConsentModal(true)}
                  >
                    <FiShield aria-hidden="true" /> Connect Bank Account
                  </button>
                  <button
                    type="button"
                    className="source-card-btn-secondary"
                    onClick={() => setShowStatementModal(true)}
                  >
                    Upload Statement
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    className="source-card-btn-primary"
                    onClick={handleQuickBankSync}
                    disabled={bankSyncing}
                  >
                    {bankSyncing ? "Syncing..." : "Sync Bank"}
                  </button>
                  <button
                    type="button"
                    className="source-card-btn-secondary"
                    onClick={() => setShowBankDetailsModal(true)}
                  >
                    Manage / Accounts
                  </button>
                  <button
                    type="button"
                    className="source-card-btn-secondary"
                    onClick={() => setShowStatementModal(true)}
                  >
                    Upload Statement
                  </button>
                </>
              )}
            </div>
            {bankSyncReport && (
              <div
                className={`bank-sync-summary ${bankSyncReport.ok ? "is-ok" : "is-error"}`}
                role="status"
              >
                {bankSyncReport.ok ? (
                  <>
                    <span>Dataset: {bankSyncReport.totalDatasetTransactions}</span>
                    <span>Fetched: {bankSyncReport.fetchedCount}</span>
                    <span>Inserted: {bankSyncReport.insertedCount}</span>
                    <span>Duplicates skipped: {bankSyncReport.duplicateCount}</span>
                    <span>Recurring candidates: {bankSyncReport.recurringCandidatesDetected}</span>
                    <span>Confirmed: {bankSyncReport.confirmedRecurringCount}</span>
                    <span>Rejected patterns: {bankSyncReport.rejectedPatternsCount}</span>
                    <span>Errors: {bankSyncReport.detectionErrorsCount}</span>
                    <span>Last synced: {dateLabel(bankSyncReport.lastSyncedAt)}</span>
                  </>
                ) : (
                  <span>Sync error: {bankSyncReport.error}</span>
                )}
              </div>
            )}
          </article>

          <article className="dashboard-source-card">
            <div>
              <div className="dashboard-source-card-head">
                <span className="dashboard-source-card-title">
                  <FiPlus aria-hidden="true" />
                  <strong>Manual Entry</strong>
                </span>
                <span className="source-status-pill is-idle">Always Ready</span>
              </div>
              <p className="dashboard-source-meta">
                Add recurring plans manually or upload PDF/image billing receipts ({smsImportCount} SMS import
                {smsImportCount === 1 ? "" : "s"} saved).
              </p>
            </div>
            <div className="dashboard-source-actions">
              <button type="button" className="source-card-btn-primary" onClick={() => setShowAddModal(true)}>
                <FiPlus aria-hidden="true" /> Add Subscription
              </button>
              <button
                type="button"
                className="source-card-btn-secondary"
                onClick={() => setShowReceiptModal(true)}
              >
                <FiUpload aria-hidden="true" /> Upload Receipt
              </button>
            </div>
          </article>
        </div>
        {selectedSources.length > 0 && (
          <p className="dashboard-source-selected">
            Preferred sources: {selectedSources.map((source) => source.toUpperCase()).join(" · ")} ·{" "}
            <Link to="/import-sms">Import SMS</Link>
          </p>
        )}
      </section>

      {/* 2. Two-Column Main Workspace */}
      <div className="dashboard-two-col-grid">
        {/* ==================== LEFT COLUMN (WIDER) ==================== */}
        <div className="dashboard-col-left">
          {/* A. Welcome / AI Banner */}
          <article className="dashboard-card welcome-ai-banner" aria-label="SubSense AI Welcome Banner">
            <div className="welcome-banner-copy">
              <span className="welcome-eyebrow">SubSense AI Overview</span>
              <h2 className="welcome-banner-title">Take Control of Your Subscriptions</h2>
              <p className="welcome-banner-desc">
                Track recurring payments, discover unused subscriptions, and save money effortlessly.
              </p>

              <div className="welcome-banner-actions">
                <Link to="/insights" className="btn-primary-purple">
                  <span>Explore Insights</span>
                  <FiArrowRight aria-hidden="true" />
                </Link>

                {isConnected && !isAuthExpired ? (
                  <button
                    type="button"
                    className="btn-secondary-lavender"
                    onClick={sync}
                    disabled={syncing}
                  >
                    <FiRefreshCw
                      className={syncing ? "spin-icon" : ""}
                      aria-hidden="true"
                    />
                    <span>{syncing ? "Syncing..." : "Sync Gmail"}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn-secondary-lavender"
                    onClick={connect}
                  >
                    <FiMail aria-hidden="true" />
                    <span>{isAuthExpired ? "Reconnect Gmail" : "Connect Gmail"}</span>
                  </button>
                )}
              </div>

              {syncFeedback && (
                <div
                  className={`banner-sync-feedback feedback-${syncFeedback.type}`}
                  role="status"
                >
                  {syncFeedback.type === "success" ? (
                    <FiCheckCircle aria-hidden="true" />
                  ) : (
                    <FiAlertCircle aria-hidden="true" />
                  )}
                  <span>{syncFeedback.message}</span>
                </div>
              )}
            </div>

            <div className="welcome-banner-visual" aria-hidden="true">
              <div className="welcome-orb-ring">
                <div className="welcome-orb-core">
                  <BrandIcon size={34} />
                </div>
                <span className="welcome-float-pill pill-top">+ Smart Scan</span>
                <span className="welcome-float-pill pill-bottom">AI Leak Guard</span>
              </div>
            </div>
          </article>

          {/* B. Monthly Spending Card */}
          <MonthlySpendingLineChart
            payments={payments}
            currency={currency}
            convert={convert}
          />

        </div>

        {/* ==================== RIGHT COLUMN (COMPACT) ==================== */}
        <div className="dashboard-col-right">
          {/* A. Total Spending Card (Premium Purple Gradient Balance Card) */}
          <article
            className="total-spending-hero-card"
            aria-label="Total Spending Balance"
          >
            <div className="total-spending-top">
              <span className="total-spending-label">Total Spending</span>
              <span className="total-spending-currency-badge">{currency}</span>
            </div>

            <div className="total-spending-amount-row">
              <h2 className="total-spending-amount">
                {format(totalSpendingValue, currency)}
              </h2>
            </div>

            <div className="total-spending-bottom">
              {spendingChangePct !== null ? (
                <span className="total-spending-delta">
                  {spendingChangePct >= 0 ? (
                    <FiTrendingUp aria-hidden="true" />
                  ) : (
                    <FiTrendingDown aria-hidden="true" />
                  )}
                  <span>
                    {spendingChangePct >= 0 ? "+" : ""}
                    {spendingChangePct.toFixed(1)}% vs last month
                  </span>
                </span>
              ) : (
                <span className="total-spending-caption">
                  Across {payments.length} completed payment{payments.length === 1 ? "" : "s"}
                </span>
              )}
            </div>
          </article>

          {/* B. Upcoming Payments */}
          <article
            className="dashboard-card lavender-card upcoming-payments-card"
            aria-label="Upcoming Payments"
          >
            <div className="card-section-header compact-header">
              <h3 className="card-section-title">Upcoming Payments</h3>
              <Link to="/subscriptions" className="view-all-link">
                <span>View All</span>
                <FiArrowRight aria-hidden="true" />
              </Link>
            </div>

            {upcomingPayments.length === 0 ? (
              <div className="compact-empty-box">
                <FiCalendar aria-hidden="true" />
                <p>No active upcoming renewals scheduled.</p>
              </div>
            ) : (
              <div className="compact-card-list">
                {upcomingPayments.map((s) => {
                  const billingDate =
                    s.next_billing_date || s.next_renewal_date || s.renewal_date;
                  const badgePalette = getMerchantBadgeColors(s.service_name);
                  const initial = (s.service_name || "S").charAt(0).toUpperCase();

                  return (
                    <div
                      key={s.id || s.service_name}
                      className="compact-list-row"
                    >
                      <div className="compact-row-left">
                        <span
                          className="merchant-avatar-badge badge-sm"
                          style={{
                            backgroundColor: badgePalette.bg,
                            color: badgePalette.fg,
                          }}
                          aria-hidden="true"
                        >
                          {initial}
                        </span>
                        <div className="compact-row-meta">
                          <strong className="compact-row-title">{s.service_name}</strong>
                          <span className="compact-row-sub">
                            {formatCalendarDate(billingDate)}
                          </span>
                        </div>
                      </div>
                      <strong className="compact-row-amount">
                        {format(s.amount, s.currency || currency)}
                      </strong>
                    </div>
                  );
                })}
              </div>
            )}
          </article>
        </div>
      </div>

      {/* 3. Two-Column Bottom Row: Top Spending Categories (Left) & Single AI Insight (Right) */}
      <div className="dashboard-bottom-insights-grid">
        {/* LEFT: Top Spending Categories (Top 4 only) */}
        <article
          className="dashboard-card lavender-card top-categories-card"
          aria-label="Top Spending Categories"
        >
          <div className="card-section-header compact-header">
            <h3 className="card-section-title">Top Spending Categories</h3>
            <Link to="/analytics" className="view-all-link">
              <span>View Detailed Analytics</span>
              <FiArrowRight aria-hidden="true" />
            </Link>
          </div>

          {topCategories.length === 0 ? (
            <div className="compact-empty-box">
              <FiPieChart aria-hidden="true" />
              <p>No spending category data available yet.</p>
            </div>
          ) : (
            <div className="top-categories-list">
              {topCategories.map((cat) => {
                const catCurr = topCategoriesData?.base_currency || currency;
                const displayAmt =
                  catCurr === currency
                    ? cat.amount
                    : convert
                    ? convert(cat.amount, catCurr) ?? cat.amount
                    : cat.amount;
                const displayCurr = catCurr === currency || convert ? currency : catCurr;
                const barWidth = Math.min(100, Math.max(0, Number(cat.percentage) || 0));

                return (
                  <div key={cat.category} className="top-category-item">
                    <div className="top-category-row">
                      <span className="top-category-name">{cat.category}</span>
                      <div className="top-category-values">
                        <strong className="top-category-amount">
                          {format(displayAmt, displayCurr)}
                        </strong>
                        <span className="top-category-pct">{cat.percentage}%</span>
                      </div>
                    </div>
                    <div
                      className="category-progress-track"
                      role="progressbar"
                      aria-valuenow={barWidth}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label={`${cat.category} percentage of total spending`}
                    >
                      <div
                        className="category-progress-fill"
                        style={{ width: `${barWidth}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </article>

        {/* RIGHT: AI Insight (Single Verified Financial Insight) */}
        <article
          className="dashboard-card lavender-card single-ai-insight-card"
          aria-label="AI Insight"
        >
          <div className="card-section-header compact-header">
            <h3 className="card-section-title">AI Insight</h3>
            <Link to="/insights" className="view-all-link">
              <span>Explore All Insights</span>
              <FiArrowRight aria-hidden="true" />
            </Link>
          </div>

          {!primaryAiInsight?.available || !primaryAiInsight?.insight ? (
            <div className="compact-empty-box">
              <FiCpu aria-hidden="true" />
              <p>{primaryAiInsight?.empty_message || "Not enough data to generate insights."}</p>
            </div>
          ) : (
            <div className={`single-ai-insight-box tone-${primaryAiInsight.insight.tone || "info"}`}>
              <div className="single-ai-insight-head">
                <span className="single-ai-icon" aria-hidden="true">
                  <FiCpu />
                </span>
                <div className="single-ai-title-wrap">
                  <strong className="single-ai-title">
                    {primaryAiInsight.insight.title}
                  </strong>
                  {primaryAiInsight.insight.metric_label && (
                    <span className="single-ai-metric-badge">
                      {primaryAiInsight.insight.metric_label}
                    </span>
                  )}
                </div>
              </div>
              <p className="single-ai-explanation">
                {primaryAiInsight.insight.explanation}
              </p>
            </div>
          )}
        </article>
      </div>

      {/* Add Subscription Modal (preserved) */}
      <AddSubscriptionModal
        isOpen={showAddModal}
        onClose={() => setShowAddModal(false)}
        onSuccess={refreshDashboard}
      />

      <ReceiptUploadModal
        isOpen={showReceiptModal}
        onClose={() => setShowReceiptModal(false)}
        onSaved={refreshDashboard}
      />

      <BankConsentModal
        isOpen={showBankConsentModal}
        onClose={() => setShowBankConsentModal(false)}
      />

      <BankAccountDetailsModal
        isOpen={showBankDetailsModal}
        onClose={() => setShowBankDetailsModal(false)}
        onOpenStatementUpload={() => {
          setShowBankDetailsModal(false);
          setShowStatementModal(true);
        }}
        onUpdated={() => {
          refreshBankSummary();
          refreshDashboard();
        }}
      />

      <BankStatementImportModal
        isOpen={showStatementModal}
        onClose={() => setShowStatementModal(false)}
        onImported={() => {
          refreshBankSummary();
          refreshDashboard();
        }}
      />
    </section>
  );
}
