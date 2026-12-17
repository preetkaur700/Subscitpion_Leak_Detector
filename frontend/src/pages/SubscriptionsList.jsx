import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useOutletContext, useSearchParams } from "react-router-dom";
import {
  FaArrowRight,
  FaBell,
  FaCalendarAlt,
  FaCheckCircle,
  FaCoins,
  FaCreditCard,
  FaExternalLinkAlt,
  FaFilter,
  FaGoogle,
  FaHistory,
  FaInfoCircle,
  FaLayerGroup,
  FaPlus,
  FaRedo,
  FaRobot,
  FaSearch,
  FaShieldAlt,
  FaSyncAlt,
  FaTimes,
} from "react-icons/fa";
import { FiChevronDown, FiLogOut, FiSettings } from "react-icons/fi";
import NotificationBell from "../components/dashboard/NotificationBell";
import PageHeader from "../components/dashboard/PageHeader";
import CurrencySelector from "../components/dashboard/CurrencySelector";
import AddSubscriptionModal from "../components/dashboard/AddSubscriptionModal";
import { formatSourceLabel } from "../components/dashboard/SourceBadge";
import SourceBadges from "../components/dashboard/SourceBadges";
import CrossSourceMatchBanner from "../components/dashboard/CrossSourceMatchBanner";
import MatchReviewModal from "../components/dashboard/MatchReviewModal";
import HistoricalRecovery from "../components/dashboard/HistoricalRecovery";
import {
  getSubscriptions,
  getSupportedSources,
  getCrossSourceMatches,
  updateSubscription,
} from "../services/subscriptionService";
import { startGmailConnection, syncGmailSubscriptions } from "../services/gmailApi";
import { updateSubscriptionStatus } from "../services/paymentApi";
import { logoutUser } from "../services/apiClient";
import { formatCurrency, normalizeCurrency } from "../utils/currency";
import {
  formatCalendarDate,
  daysUntilCalendarDate,
  parseCalendarToUtcDate,
} from "../utils/dateFormat";
import { useCurrency } from "../context/CurrencyContext";
import {
  buildGmailUrl,
  openGmailSafely,
  isValidGmailMessageId,
  isMobileOrSmallScreen,
} from "../utils/gmailUrlHelper";

const EDITABLE_STATUS_OPTIONS = [
  { value: "active", label: "Active" },
  { value: "trial", label: "Trial" },
  { value: "paused", label: "Paused" },
  { value: "cancelled", label: "Cancelled" },
  { value: "expired", label: "Expired" },
  { value: "needs_verification", label: "Needs Verification" },
];

const FILTER_STATUS_OPTIONS = [
  { value: "all", label: "All Statuses" },
  { value: "active", label: "Active" },
  { value: "trial", label: "Trial" },
  { value: "paused", label: "Paused" },
  { value: "cancelled", label: "Cancelled" },
  { value: "expired", label: "Expired" },
  { value: "needs_verification", label: "Needs Verification" },
];

function getDisplayStatus(sub) {
  const raw = String(sub.subscription_status || "needs_verification").toLowerCase();
  if (raw === "active") {
    return { key: "active", label: "Active" };
  }
  if (raw === "trial") {
    return { key: "trial", label: "Trial" };
  }
  if (raw === "cancelled" || raw === "canceled") {
    return { key: "cancelled", label: "Cancelled" };
  }
  if (raw === "expired" || raw === "paused") {
    return {
      key: raw,
      label: raw.charAt(0).toUpperCase() + raw.slice(1),
    };
  }
  return { key: "needs_verification", label: "Needs Verification" };
}

function formatRenewalTypeLabel(type) {
  const t = String(type || "").toLowerCase();
  if (t === "confirmed") return "Confirmed";
  if (t === "estimated") return "Estimated";
  return "Not detected";
}

function monthlyCost(s, baseCurrency, convertFn) {
  let a = 0;
  if (s.converted_amount !== undefined && s.converted_amount !== null && s.base_currency === baseCurrency) {
    a = Number(s.converted_amount) || 0;
  } else if (s.currency === baseCurrency) {
    a = Number(s.amount) || 0;
  } else if (convertFn) {
    const conv = convertFn(s.amount, s.currency);
    a = conv !== null && !isNaN(conv) ? conv : 0;
  }
  const c = String(s.billing_cycle || "unknown").toLowerCase();
  if (!c || c === "unknown") return 0;
  return c.includes("year") || c.includes("annual")
    ? a / 12
    : c.includes("half") || c.includes("semi") || c.includes("biannual")
    ? a / 6
    : c.includes("quarter")
    ? a / 3
    : c.includes("week")
    ? a * 4.33
    : a;
}

function formatDate(value) {
  return formatCalendarDate(value, "en-IN", { day: "2-digit", month: "long", year: "numeric" }, "Not detected");
}

function countdown(value) {
  if (!value) return "Renewal date not detected";
  const days = daysUntilCalendarDate(value);
  if (days === null) return "Renewal date not detected";
  return days < 0
    ? "Renewal date passed"
    : days === 0
    ? "Renews today"
    : `Renews in ${days} day${days === 1 ? "" : "s"}`;
}

function serviceAvatarColor(name = "") {
  const colors = ["#6587e8", "#56b98e", "#d670a2", "#d6a65a", "#9976e8", "#42a5bf"];
  return colors[[...name].reduce((t, l) => t + l.charCodeAt(0), 0) % colors.length];
}

function SubscriptionServiceIcon({ subscription }) {
  const [imageUnavailable, setImageUnavailable] = useState(false);
  const serviceName = String(subscription.service_name || "");
  const iconUrl = subscription.logo_url || subscription.icon_url || subscription.service_icon_url;
  const FallbackIcon = /chatgpt|openai/i.test(serviceName) ? FaRobot : FaCreditCard;

  return (
    <span
      className="subscription-service-icon"
      style={{ background: serviceAvatarColor(serviceName) }}
      aria-hidden="true"
    >
      {iconUrl && !imageUnavailable ? (
        <img
          src={iconUrl}
          alt=""
          loading="lazy"
          onError={() => setImageUnavailable(true)}
        />
      ) : (
        <FallbackIcon className="subscription-service-fallback-icon" />
      )}
    </span>
  );
}

export default function SubscriptionsList() {
  const {
    dashboard,
    refreshDashboard,
    selectedAccount,
    onSelectCurrency,
    onToggleSidebar,
  } = useOutletContext();
  const navigate = useNavigate();
  const { baseCurrency, format, convert } = useCurrency();
  const [searchParams, setSearchParams] = useSearchParams();
  const [activeView, setActiveView] = useState(() =>
    searchParams.get("tab") === "historical" ? "historical" : "overview"
  );

  // Multi-Source State
  const [subscriptionsList, setSubscriptionsList] = useState([]);
  const [supportedSources, setSupportedSources] = useState([]);
  const [crossSourceMatches, setCrossSourceMatches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Filters & Search
  const [sourceFilter, setSourceFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");

  // Modals & User Actions
  const [selectedSub, setSelectedSub] = useState(null);
  const [selectedMatch, setSelectedMatch] = useState(null);
  const [savingStatus, setSavingStatus] = useState(false);
  const [syncingGmail, setSyncingGmail] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const profileDropdownRef = useRef(null);

  const user = dashboard?.user || {};
  const userName = user.name || user.email?.split("@")[0] || "User";
  const currency = normalizeCurrency(
    baseCurrency || dashboard?.fx_metadata?.base_currency || "INR"
  );
  const isConnected = Boolean(dashboard?.gmail_connected);

  useEffect(() => {
    function handleOutside(event) {
      if (profileDropdownRef.current && !profileDropdownRef.current.contains(event.target)) {
        setProfileMenuOpen(false);
      }
    }
    function handleEscape(event) {
      if (event.key === "Escape") setProfileMenuOpen(false);
    }
    document.addEventListener("mousedown", handleOutside);
    document.addEventListener("keydown", handleEscape);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      document.removeEventListener("keydown", handleEscape);
    };
  }, []);

  const loadData = useCallback(async (signal) => {
    setLoading(true);
    setError(null);

    try {
      const [subsRes, sourcesRes, matchesRes] = await Promise.all([
        getSubscriptions({ account: selectedAccount, signal }),
        getSupportedSources().catch(() => ({ sources: [] })),
        getCrossSourceMatches({ account: selectedAccount, signal }).catch(() => ({ matches: [] })),
      ]);

      setSubscriptionsList(subsRes.subscriptions || []);
      setSupportedSources(sourcesRes.sources || []);
      setCrossSourceMatches(matchesRes.matches || []);
      setError(null);
    } catch (err) {
      if (signal?.aborted) return;
      console.error("Failed to load subscriptions data:", err);
      setError(
        err.message || "Unable to load subscriptions. Please verify your connection."
      );
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [selectedAccount]);

  useEffect(() => {
    const controller = new AbortController();
    Promise.resolve().then(() => {
      if (!controller.signal.aborted) {
        loadData(controller.signal);
      }
    });
    return () => controller.abort();
  }, [loadData, selectedAccount]);

  function switchView(nextView) {
    setActiveView(nextView);
    if (nextView === "historical") {
      setSearchParams({ tab: "historical" }, { replace: true });
    } else {
      setSearchParams({}, { replace: true });
    }
  }

  async function connect() {
    try {
      const { authorizationUrl } = await startGmailConnection();
      window.location.assign(authorizationUrl);
    } catch (e) {
      alert(e.message || "Unable to start Gmail connection.");
    }
  }

  async function refresh() {
    if (syncingGmail) return;
    setSyncingGmail(true);
    try {
      const targetAccount = selectedAccount || dashboard?.active_account || null;
      await syncGmailSubscriptions(targetAccount);
      if (refreshDashboard) await refreshDashboard();
      await loadData();
    } catch (e) {
      if (e.code === "AUTH_EXPIRED") {
        window.alert("Your Gmail authorization has expired. Reconnect this account to continue syncing.");
      } else {
        window.alert(e.message || "Unable to refresh subscriptions from Gmail.");
      }
    } finally {
      setSyncingGmail(false);
    }
  }

  async function handleStatusChange(newStatus) {
    if (!selectedSub) return;
    setSavingStatus(true);
    try {
      await updateSubscriptionStatus(selectedSub.id, newStatus);
      setSelectedSub((prev) => ({ ...prev, subscription_status: newStatus }));
      await loadData();
      if (refreshDashboard) await refreshDashboard();
    } catch (e) {
      window.alert(e.message || "Unable to update subscription status.");
    } finally {
      setSavingStatus(false);
    }
  }

  // Summary metrics strictly grounded in backend subscription records
  const summary = useMemo(() => {
    const active = subscriptionsList.filter((s) => {
      const st = String(s.subscription_status || "").toLowerCase();
      return st === "active";
    }).length;
    const monthly = subscriptionsList
      .filter((s) => {
        const st = String(s.subscription_status || "").toLowerCase();
        return st === "active";
      })
      .reduce((sum, s) => sum + monthlyCost(s, currency, convert), 0);

    return { active, monthly };
  }, [subscriptionsList, currency, convert]);

  const availableSources = useMemo(
    () => supportedSources.filter((src) => src.available !== false),
    [supportedSources]
  );

  // Unified Filtering: Status + Optional Source + Search
  const filteredSubscriptions = useMemo(() => {
    return subscriptionsList.filter((s) => {
      if (sourceFilter !== "all") {
        const subSources = Array.isArray(s.sources)
          ? s.sources.map((x) => String(x).toLowerCase())
          : [String(s.source || "").toLowerCase()];
        if (!subSources.includes(sourceFilter.toLowerCase())) return false;
      }

      if (statusFilter !== "all") {
        const display = getDisplayStatus(s);
        if (display.key !== statusFilter.toLowerCase()) {
          return false;
        }
      }

      if (searchQuery.trim()) {
        const query = searchQuery.trim().toLowerCase();
        const serviceMatch = String(s.service_name || "").toLowerCase().includes(query);
        const merchantMatch = String(s.normalized_merchant || "").toLowerCase().includes(query);
        const planMatch = String(s.metadata?.plan_name || "").toLowerCase().includes(query);
        const categoryMatch = String(s.metadata?.merchant_category || s.category || "")
          .toLowerCase()
          .includes(query);
        if (!serviceMatch && !merchantMatch && !planMatch && !categoryMatch) return false;
      }

      return true;
    });
  }, [subscriptionsList, sourceFilter, statusFilter, searchQuery]);

  // Split confirmed subscriptions vs recurring candidates needing review when viewing All Statuses
  const confirmedFiltered = useMemo(
    () => filteredSubscriptions.filter((s) => getDisplayStatus(s).key !== "needs_verification"),
    [filteredSubscriptions]
  );

  const reviewCandidatesFiltered = useMemo(
    () => filteredSubscriptions.filter((s) => getDisplayStatus(s).key === "needs_verification"),
    [filteredSubscriptions]
  );

  // Upcoming renewals within next 30 days (confirmed active only)
  const nearRenewals = useMemo(() => {
    return subscriptionsList.filter((s) => {
      const rawStatus = (s.subscription_status || "").toLowerCase();
      if (["cancelled", "expired", "paused", "needs_verification"].includes(rawStatus)) return false;
      if (!s.next_billing_date || !parseCalendarToUtcDate(s.next_billing_date)) return false;
      const d = daysUntilCalendarDate(s.next_billing_date);
      return d !== null && d >= 0 && d <= 30;
    });
  }, [subscriptionsList]);

  const nextRenewal = useMemo(() => {
    return [...nearRenewals]
      .filter((subscription) => parseCalendarToUtcDate(subscription.next_billing_date))
      .sort(
        (a, b) =>
          parseCalendarToUtcDate(a.next_billing_date).getTime() -
          parseCalendarToUtcDate(b.next_billing_date).getTime()
      )[0] || null;
  }, [nearRenewals]);

  const hasAnySubscriptions = subscriptionsList.length > 0;

  return (
    <section className="dashboard-section subscriptions-page" aria-label="Subscriptions Management">
      <PageHeader title="Subscriptions" subtitle="Track your recurring plans, monthly commitments, upcoming renewals, and subscription history." Icon={FaCalendarAlt} onToggleSidebar={onToggleSidebar} className="subscriptions-header" controlsClassName="subscriptions-header-controls">
          <CurrencySelector currentCurrency={currency} onCurrencyChange={onSelectCurrency} />
          <NotificationBell className="subscriptions-mobile-notifications" />
          <div className="header-profile-dropdown-wrap" ref={profileDropdownRef}>
            <button
              type="button"
              className="header-user-pill"
              onClick={() => setProfileMenuOpen((open) => !open)}
              aria-expanded={profileMenuOpen}
              aria-haspopup="menu"
              title={user.email || userName}
            >
              <span className="header-user-avatar" aria-hidden="true">
                {user.picture || user.profile_picture ? <img src={user.picture || user.profile_picture} alt="" referrerPolicy="no-referrer" /> : userName.charAt(0).toUpperCase()}
              </span>
              <span className="header-user-name">{userName}</span>
              <FiChevronDown className="header-user-caret" aria-hidden="true" />
            </button>
            {profileMenuOpen && (
              <div className="header-user-menu" role="menu">
                <div className="header-user-menu-info">
                  <strong>{userName}</strong>
                  {user.email && <span>{user.email}</span>}
                </div>
                <button type="button" role="menuitem" className="header-user-menu-item" onClick={() => { setProfileMenuOpen(false); navigate("/settings"); }}>
                  <FiSettings aria-hidden="true" /> <span>Account &amp; Theme Settings</span>
                </button>
                <button type="button" role="menuitem" className="header-user-menu-item is-danger" onClick={() => { setProfileMenuOpen(false); logoutUser(); }}>
                  <FiLogOut aria-hidden="true" /> <span>Logout</span>
                </button>
              </div>
            )}
          </div>
      </PageHeader>

      <section className="subscriptions-hero" aria-label="Subscription overview">
        <div className="subscriptions-hero-copy">
          <span className="subscriptions-hero-eyebrow">YOUR RECURRING PLANS</span>
          <h2>Manage Your <span>Subscriptions</span></h2>
          <p>Keep track of your recurring payments and never miss a renewal.</p>
        </div>
        <div className="subscriptions-hero-art" aria-hidden="true">
          <span className="subscriptions-hero-orbit subscriptions-hero-orbit-one" />
          <span className="subscriptions-hero-orbit subscriptions-hero-orbit-two" />
          <div className="subscriptions-hero-calendar"><FaCalendarAlt /><b /><i /></div>
          <div className="subscriptions-hero-payment"><FaCreditCard /><span /></div>
          <div className="subscriptions-hero-bell"><FaBell /><span /></div>
        </div>
        <button type="button" className="subscriptions-hero-add" onClick={() => setShowAddModal(true)}>
          <FaPlus aria-hidden="true" /> Add Subscription
        </button>
      </section>

      {/* Clean Section Switcher: Active & Tracked vs Historical Recovery */}
      <div className="subscriptions-view-tabs" role="tablist" aria-label="Subscription Views">
        <button
          type="button"
          role="tab"
          aria-selected={activeView === "overview"}
          className={`sub-view-tab-btn ${activeView === "overview" ? "active" : ""}`}
          onClick={() => switchView("overview")}
        >
          <FaLayerGroup aria-hidden="true" /> Subscriptions Overview
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeView === "historical"}
          className={`sub-view-tab-btn ${activeView === "historical" ? "active" : ""}`}
          onClick={() => switchView("historical")}
        >
          <FaHistory aria-hidden="true" /> Historical Recovery
        </button>
      </div>

      {/* Gmail Connection Alert Banner if not connected */}
      {!isConnected && (
        <div className="gmail-alert-banner" role="status">
          <div className="gmail-alert-content">
            <FaGoogle className="gmail-alert-icon" aria-hidden="true" />
            <div>
              <strong>Connect Gmail for Automatic Detection</strong>
              <p>
                Connect your Gmail account to automatically scan receipts, recover historical subscriptions, and track renewals.
              </p>
            </div>
          </div>
          <button type="button" className="connect-prompt-btn-sm" onClick={connect}>
            <FaGoogle aria-hidden="true" /> Connect Gmail
          </button>
        </div>
      )}

      {activeView === "historical" ? (
        <HistoricalRecovery
          selectedAccount={selectedAccount}
          isConnected={isConnected}
          currency={currency}
          onRecoveredChange={async () => {
            await loadData();
            if (refreshDashboard) await refreshDashboard();
          }}
        />
      ) : (
        <>
          {crossSourceMatches.length > 0 && (
            <CrossSourceMatchBanner
              matches={crossSourceMatches}
              onReviewMatch={(match) => setSelectedMatch(match)}
            />
          )}

          {loading ? (
            <div className="subscriptions-loading-card" role="status" aria-live="polite">
              <FaSyncAlt className="subscription-spin" aria-hidden="true" />
              <h3>Loading your subscriptions...</h3>
              <p>Retrieving multi-source records and recurring commitments.</p>
            </div>
          ) : error ? (
            <article className="dashboard-card dashboard-error-card" role="alert">
              <div className="dashboard-error-icon" aria-hidden="true">
                <FaShieldAlt />
              </div>
              <h2>Unable to Load Subscriptions</h2>
              <p className="dashboard-error-message">{error}</p>
              <div className="dashboard-error-actions">
                <button type="button" className="dashboard-primary-btn" onClick={loadData}>
                  <FaRedo className="btn-icon-spin" aria-hidden="true" /> Retry
                </button>
              </div>
            </article>
          ) : !hasAnySubscriptions ? (
            <article className="dashboard-card dashboard-empty-hero">
              <div className="empty-hero-icon" aria-hidden="true">
                <FaCalendarAlt />
              </div>
              <h2>No Subscriptions Found</h2>
              <p className="empty-hero-sub">
                {isConnected
                  ? "Your Gmail is connected, but no subscriptions have been detected yet. Try Historical Recovery to scan previous years or add a subscription manually."
                  : "No subscriptions found yet. Add a subscription manually or connect Gmail to get started."}
              </p>
              <div className="empty-hero-buttons">
                {!isConnected ? (
                  <button type="button" className="btn-primary-gradient" onClick={connect}>
                    <FaGoogle aria-hidden="true" /> Connect Gmail
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn-primary-gradient"
                    onClick={() => switchView("historical")}
                  >
                    Open Historical Recovery
                  </button>
                )}
                <button
                  type="button"
                  className="btn-secondary-outline"
                  onClick={() => setShowAddModal(true)}
                >
                  <FaPlus aria-hidden="true" /> Add Subscription
                </button>
              </div>
            </article>
          ) : (
            <>
              {/* Compact 3-Card Summary */}
              <div className="subscription-summary-grid premium-subscription-summary">
                <article className="subscription-cost-summary">
                  <div className="subscription-summary-card-heading">
                    <span>Monthly Recurring Cost</span>
                    <span className="subscription-summary-icon" aria-hidden="true"><FaCoins /></span>
                  </div>
                  <strong>{format(summary.monthly, currency)}</strong>
                  <small>Estimated monthly commitment</small>
                </article>
                <article>
                  <div className="subscription-summary-card-heading">
                    <span>Active Subscriptions</span>
                    <span className="subscription-summary-icon" aria-hidden="true"><FaCheckCircle /></span>
                  </div>
                  <strong>{summary.active}</strong>
                  <small className="subscription-active-indicator"><i aria-hidden="true" /> Currently active plans</small>
                </article>
                <article>
                  <div className="subscription-summary-card-heading">
                    <span>Upcoming Renewals</span>
                    <span className="subscription-summary-icon" aria-hidden="true"><FaCalendarAlt /></span>
                  </div>
                  <strong>{nearRenewals.length}</strong>
                  <small>
                    {nextRenewal
                      ? `Next: ${formatDate(nextRenewal.next_billing_date)} · ${formatRenewalTypeLabel(nextRenewal.renewal_type)}`
                      : "No renewals in the next 30 days"}
                  </small>
                </article>
                <article className="subscription-annual-summary">
                  <div className="subscription-summary-card-heading">
                    <span>Annual Spending</span>
                    <span className="subscription-summary-icon" aria-hidden="true"><FaCalendarAlt /></span>
                  </div>
                  <strong>{format(summary.monthly * 12, currency)}</strong>
                  <small>Estimated at the current monthly run rate</small>
                </article>
              </div>

              {/* Search & Filter Bar */}
              <div className="subscriptions-controls-bar premium-subscriptions-controls">
                <div className="subscriptions-filter-heading">
                  <FaFilter aria-hidden="true" />
                  <div><strong>Filters &amp; Search</strong><small>Find subscriptions by service, status, or source.</small></div>
                </div>
                <div className="sub-search-input-wrap">
                  <FaSearch className="sub-search-icon" aria-hidden="true" />
                  <input
                    type="text"
                    className="sub-search-input"
                    placeholder="Search subscriptions..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    aria-label="Search subscriptions"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      className="sub-search-clear"
                      onClick={() => setSearchQuery("")}
                      aria-label="Clear search query"
                    >
                      <FaTimes aria-hidden="true" />
                    </button>
                  )}
                </div>

                <div className="sub-filter-controls premium-sub-filter-controls">
                  <select
                    id="status-filter-select"
                    className="sub-filter-select"
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    aria-label="Filter by subscription status"
                  >
                    {FILTER_STATUS_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>

                  <select
                    id="source-filter-select"
                    className="sub-filter-select"
                    value={sourceFilter}
                    onChange={(e) => setSourceFilter(e.target.value)}
                    aria-label="Filter by subscription source"
                  >
                    <option value="all">All Sources</option>
                    {availableSources.map((src) => (
                      <option key={src.name} value={src.name}>
                        {formatSourceLabel(src.name)}
                      </option>
                    ))}
                  </select>
                  <button type="button" className="subscriptions-filter-refresh" onClick={refresh} disabled={!isConnected || syncingGmail} title={isConnected ? "Refresh subscriptions from Gmail" : "Connect Gmail to enable refresh"}>
                    <FaSyncAlt className={syncingGmail ? "subscription-spin" : ""} aria-hidden="true" />
                    <span>{syncingGmail ? "Refreshing..." : "Refresh"}</span>
                  </button>
                </div>
              </div>

              <div className="subscriptions-content-grid">
                {[
                  {
                    key: "confirmed",
                    title: statusFilter === "needs_verification" ? "Recurring Candidates Requiring Review" : "Subscriptions",
                    subtitle: statusFilter === "needs_verification" ? "Unconfirmed patterns, failed/refunded notices, or variable utilities awaiting review." : null,
                    items: statusFilter === "all" ? confirmedFiltered : filteredSubscriptions,
                  },
                  ...(statusFilter === "all" && reviewCandidatesFiltered.length > 0
                    ? [
                        {
                          key: "candidates",
                          title: "Recurring Candidates Requiring Review",
                          subtitle: "Variable bills or unconfirmed charges kept separate from active commitments until verified.",
                          items: reviewCandidatesFiltered,
                        },
                      ]
                    : []),
                ].map((section) => (
                <section className="subscriptions-table-card" key={section.key}>
                  <div className="subscriptions-card-header">
                    <div>
                      <h2>
                        <FaLayerGroup className="subscriptions-card-heading-icon" aria-hidden="true" />
                        {section.title}{" "}
                        <span className="sub-count-tag">({section.items.length})</span>
                      </h2>
                      {section.subtitle && (
                        <p style={{ margin: "0.25rem 0 0", fontSize: "0.85rem", color: "#64748B" }}>
                          {section.subtitle}
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="subscription-mobile-list">
                    {section.items.map((s) => {
                      const displayStatus = getDisplayStatus(s);
                      const normalizedMonthlyCost = monthlyCost(s, currency, convert);
                      const daysText = countdown(s.next_billing_date);
                      return (
                        <article
                          className="subscription-mobile-card"
                          key={`mobile-${s.id}`}
                          onClick={() => setSelectedSub(s)}
                        >
                          <div className="subscription-mobile-card-top">
                            <SubscriptionServiceIcon subscription={s} />
                            <div className="subscription-mobile-card-service">
                              <strong className="sub-service-name">{s.service_name}</strong>
                              {s.status_verified_at && <small>Verified</small>}
                            </div>
                            <span className={`subscription-status status-${displayStatus.key}`}>
                              {displayStatus.label}
                            </span>
                            <button
                              type="button"
                              className="subscription-mobile-details"
                              aria-label={`View details for ${s.service_name}`}
                              onClick={(event) => {
                                event.stopPropagation();
                                setSelectedSub(s);
                              }}
                            >
                              <FaArrowRight aria-hidden="true" />
                            </button>
                          </div>
                          <div className="subscription-mobile-card-info">
                            <div className="subscription-mobile-cost">
                              <span>Cost</span>
                              <strong>{format(s.amount, s.currency)} <small>/ {s.billing_cycle || "unknown"}</small></strong>
                              {normalizedMonthlyCost > 0 && (
                                <small className="sub-mobile-monthly-cost">{format(normalizedMonthlyCost, currency)} / month</small>
                              )}
                            </div>
                            <div className="subscription-mobile-source">
                              <span>Source</span>
                              <strong>{formatSourceLabel(s.primary_source || s.source || "manual")}</strong>
                            </div>
                          </div>
                          <div className="subscription-mobile-renewal">
                            <span>Next renewal</span>
                            <strong>{formatDate(s.next_billing_date)}</strong>
                            {s.next_billing_date && <small>{daysText}</small>}
                          </div>
                        </article>
                      );
                    })}
                    {!section.items.length && (
                      <div className="subscription-mobile-empty">
                        {searchQuery || sourceFilter !== "all" || statusFilter !== "all" ? (
                          <>
                            <p>No subscriptions match your search or filter criteria.</p>
                            <button type="button" className="sub-clear-filter-btn" onClick={() => {
                              setSearchQuery("");
                              setSourceFilter("all");
                              setStatusFilter("all");
                            }}>Reset Filters</button>
                          </>
                        ) : "No confirmed subscriptions found for this view."}
                      </div>
                    )}
                  </div>

                  <div className="subscriptions-table-scroll">
                    <table>
                      <thead>
                        <tr>
                          <th>Service Name</th>
                          <th>Cost / Billing Cycle</th>
                          <th>Subscribed On</th>
                          <th>Next Renewal</th>
                          <th>Status</th>
                          <th className="subscription-actions-col">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {section.items.map((s) => {
                          const displayStatus = getDisplayStatus(s);
                          const daysText = countdown(s.next_billing_date);
                          const normalizedMonthlyCost = monthlyCost(s, currency, convert);
                          return (
                            <tr
                              key={s.id}
                              className="subscription-row"
                              onClick={() => {
                                setSelectedSub(s);
                              }}
                            >
                              <td data-label="Service">
                                <div className="sub-service-cell">
                                  <SubscriptionServiceIcon subscription={s} />
                                  <div>
                                    <strong className="sub-service-name">{s.service_name}</strong>
                                    <small>
                                      {formatSourceLabel(s.primary_source || s.source || "manual")}
                                      {s.status_verified_at ? " · Verified" : ""}
                                    </small>
                                  </div>
                                </div>
                              </td>

                              <td data-label="Cost / Cycle">
                                <div className="sub-cost-cell">
                                  <strong>{format(s.amount, s.currency)}</strong>
                                  {(() => {
                                    const isDifferent = s.currency !== currency;
                                    if (!isDifferent) return null;

                                    let convertedVal = null;
                                    if (
                                      s.converted_amount !== null &&
                                      s.converted_amount !== undefined &&
                                      s.base_currency === currency
                                    ) {
                                      convertedVal = s.converted_amount;
                                    } else if (convert) {
                                      convertedVal = convert(s.amount, s.currency);
                                    }

                                    if (convertedVal !== null && !isNaN(convertedVal)) {
                                      return (
                                        <div
                                          className="fx-converted-pill"
                                          title={`Converted to ${currency}`}
                                        >
                                          ≈ {format(convertedVal, currency)}
                                        </div>
                                      );
                                    }
                                    return null;
                                  })()}
                                  <small>/ {s.billing_cycle || "unknown"}</small>
                                  {normalizedMonthlyCost > 0 && (
                                    <small className="sub-mobile-monthly-cost">{format(normalizedMonthlyCost, currency)} / month</small>
                                  )}
                                </div>
                              </td>

                              <td data-label="Subscribed On">
                                <span className="sub-renewal-date">
                                  {formatDate(s.subscribed_on || s.start_date || s.first_detected || s.created_at)}
                                </span>
                              </td>

                              <td data-label="Next Renewal">
                                <div className="sub-renewal-cell">
                                  <span className="sub-renewal-date">{formatDate(s.next_billing_date)}</span>
                                  <small className={daysText.includes("2 day") ? "renewal-warning" : ""}>
                                    {daysText}
                                    {s.next_billing_date
                                      ? ` · ${formatRenewalTypeLabel(s.renewal_type)}`
                                      : ""}
                                  </small>
                                </div>
                              </td>

                              <td data-label="Status">
                                <span className={`subscription-status status-${displayStatus.key}`}>
                                  {displayStatus.label}
                                </span>
                              </td>

                              <td data-label="Actions" className="subscription-actions-cell">
                                <div className="sub-actions-group">
                                  <button
                                    type="button"
                                    className="subscription-view-btn"
                                    aria-label={`View details for ${s.service_name}`}
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      setSelectedSub(s);
                                    }}
                                  >
                                    Details <FaArrowRight aria-hidden="true" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}

                        {!section.items.length && (
                          <tr className="subscriptions-empty-row">
                            <td colSpan="6" className="subscriptions-empty">
                              {searchQuery || sourceFilter !== "all" || statusFilter !== "all" ? (
                                <div className="sub-no-results">
                                  <p>No subscriptions match your search or filter criteria.</p>
                                  <button
                                    type="button"
                                    className="sub-clear-filter-btn"
                                    onClick={() => {
                                      setSearchQuery("");
                                      setSourceFilter("all");
                                      setStatusFilter("all");
                                    }}
                                  >
                                    Reset Filters
                                  </button>
                                </div>
                              ) : (
                                "No confirmed subscriptions found for this view."
                              )}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </section>
                ))}
              </div>
            </>
          )}
        </>
      )}

      {/* SUBSCRIPTION DETAILS MODAL */}
      {selectedSub && (
        <SubscriptionDetailsModal
          subscription={selectedSub}
          gmailEmail={
            selectedAccount && selectedAccount !== "all"
              ? selectedAccount
              : dashboard?.active_account || dashboard?.connected_email
          }
          saving={savingStatus}
          onStatusChange={handleStatusChange}
          onSaveEdit={async (id, payload) => {
            await updateSubscription(id, payload);
            await loadData();
            if (refreshDashboard) await refreshDashboard();
            setSelectedSub(null);
          }}
          onClose={() => {
            setSelectedSub(null);
          }}
        />
      )}

      {/* CROSS-SOURCE MATCH REVIEW MODAL */}
      {selectedMatch && (
        <MatchReviewModal
          match={selectedMatch}
          onClose={() => setSelectedMatch(null)}
        />
      )}

      {/* ADD SUBSCRIPTION MODAL */}
      <AddSubscriptionModal
        isOpen={showAddModal}
        onClose={() => setShowAddModal(false)}
        onAdded={async () => {
          await loadData();
          if (refreshDashboard) await refreshDashboard();
        }}
      />
    </section>
  );
}

function renderSafeMetadataSection(metadata) {
  if (!metadata || typeof metadata !== "object" || Object.keys(metadata).length === 0) {
    return null;
  }

  const SENSITIVE_PATTERNS = /token|secret|password|key|auth|cookie|credential|hash|session/i;

  const safeEntries = Object.entries(metadata).filter(([key, val]) => {
    if (SENSITIVE_PATTERNS.test(key)) return false;
    if (typeof val === "object" && val !== null) return false;
    return val !== undefined && val !== null && String(val).trim() !== "";
  });

  if (safeEntries.length === 0) return null;

  return (
    <section className="modal-metadata-card" aria-label="Subscription metadata">
      <h4>
        <FaInfoCircle aria-hidden="true" /> Source Metadata
      </h4>
      <dl className="modal-metadata-grid">
        {safeEntries.map(([key, val]) => {
          const label = key
            .replace(/[_-]+/g, " ")
            .split(" ")
            .filter(Boolean)
            .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
            .join(" ");
          return (
            <div key={key} className="modal-metadata-item">
              <dt>{label}</dt>
              <dd>{String(val)}</dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

function SubscriptionDetailsModal({
  subscription: s,
  initialEditMode = false,
  gmailEmail,
  onClose,
  onStatusChange,
  onSaveEdit,
  saving,
}) {
  const [editing, setEditing] = useState(initialEditMode);
  const [editAmount, setEditAmount] = useState(String(s.amount || ""));
  const [editCycle, setEditCycle] = useState(s.billing_cycle || "unknown");
  const [editNextRenewal, setEditNextRenewal] = useState(
    s.next_billing_date ? String(s.next_billing_date).slice(0, 10) : ""
  );
  const [editStatus, setEditStatus] = useState(
    getDisplayStatus(s).key || "active"
  );
  const [savingEdit, setSavingEdit] = useState(false);

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  const confidence = Number(s.status_confidence || s.confidence) || 0;
  const targetEmail = s.gmail_account_email || gmailEmail;
  const isGmailSource =
    (Array.isArray(s.sources) && s.sources.includes("gmail")) || s.source === "gmail";
  const emailLink = isGmailSource
    ? buildGmailUrl({
        messageId: isValidGmailMessageId(s.email_id) ? s.email_id : null,
        accountEmail: targetEmail,
      })
    : null;

  const uniqueSources = Array.isArray(s.sources)
    ? [...new Set(s.sources.filter(Boolean))]
    : s.source
    ? [s.source]
    : [];

  const displayStatus = getDisplayStatus(s);
  const renewalLabel = formatRenewalTypeLabel(s.renewal_type);
  const statusEvidenceList = Array.isArray(s.status_evidence)
    ? s.status_evidence
    : [];

  async function submitEditForm(e) {
    e.preventDefault();
    setSavingEdit(true);
    try {
      await onSaveEdit(s.id, {
        amount: Number(editAmount),
        billing_cycle: editCycle,
        next_billing_date: editNextRenewal || null,
        subscription_status: editStatus,
      });
    } catch (err) {
      window.alert(err.message || "Failed to update subscription.");
    } finally {
      setSavingEdit(false);
    }
  }

  return (
    <div className="payment-modal-backdrop" onMouseDown={onClose}>
      <section
        className="payment-modal subscription-modal"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="sub-modal-title"
      >
        <button className="modal-close" onClick={onClose} aria-label="Close subscription details">
          <FaTimes />
        </button>

        <header className="sub-modal-header">
          <h2 id="sub-modal-title">Subscription Details</h2>
          <h3>{s.service_name}</h3>
        </header>

        <div className="historical-modal-meta-actions">
          <span className={`subscription-status status-${displayStatus.key}`}>
            {displayStatus.label}
          </span>
          <button
            type="button"
            className="sub-clear-filter-btn"
            onClick={() => setEditing((v) => !v)}
          >
            {editing ? "Back to Details" : "Edit Subscription"}
          </button>
        </div>

        {editing ? (
          <form className="historical-edit-form" onSubmit={submitEditForm}>
            <div className="historical-edit-row">
              <label>
                Amount ({s.currency})
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={editAmount}
                  onChange={(e) => setEditAmount(e.target.value)}
                />
              </label>
              <label>
                Billing Cycle
                <select
                  value={editCycle}
                  onChange={(e) => setEditCycle(e.target.value)}
                >
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                  <option value="quarterly">Quarterly</option>
                  <option value="half-yearly">Half-Yearly</option>
                  <option value="yearly">Yearly</option>
                  <option value="custom">Custom</option>
                  <option value="unknown">Unknown</option>
                </select>
              </label>
            </div>
            <div className="historical-edit-row">
              <label>
                Next Renewal Date
                <input
                  type="date"
                  value={editNextRenewal}
                  onChange={(e) => setEditNextRenewal(e.target.value)}
                />
              </label>
              <label>
                Status
                <select
                  value={editStatus}
                  onChange={(e) => setEditStatus(e.target.value)}
                >
                  {EDITABLE_STATUS_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="historical-edit-actions">
              <button
                type="button"
                className="sub-clear-filter-btn"
                onClick={() => setEditing(false)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="subscription-refresh-btn"
                disabled={savingEdit}
              >
                {savingEdit ? "Saving..." : "Save Changes"}
              </button>
            </div>
          </form>
        ) : (
          <>
            <dl className="sub-modal-dl">
              <div>
                <dt>Cost &amp; Billing Frequency</dt>
                <dd>
                  <strong>{formatCurrency(s.amount, s.currency)}</strong> / {s.billing_cycle || "unknown"}
                </dd>
              </div>

              {s.normalized_merchant && s.normalized_merchant !== "unknown" && (
                <div>
                  <dt>Normalized Merchant</dt>
                  <dd>{s.normalized_merchant}</dd>
                </div>
              )}

              <div>
                <dt>Next Renewal ({renewalLabel})</dt>
                <dd>
                  {formatDate(s.next_billing_date)}
                  <small>{countdown(s.next_billing_date)}</small>
                </dd>
              </div>

              <div>
                <dt>Last Payment Date</dt>
                <dd>{formatDate(s.payment_date || s.last_payment_date)}</dd>
              </div>

              <div>
                <dt>Status</dt>
                <dd>
                  <select
                    value={displayStatus.key}
                    disabled={saving}
                    onChange={(e) => onStatusChange(e.target.value.toLowerCase())}
                    aria-label="Change subscription status"
                  >
                    {EDITABLE_STATUS_OPTIONS.map((opt) => (
                      <option key={opt.value} value={opt.value}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                </dd>
              </div>

              <div>
                <dt>Detection Sources</dt>
                <dd>
                  <SourceBadges
                    sources={uniqueSources}
                    source={s.source}
                    showProvenanceText={true}
                    size="sm"
                  />
                </dd>
              </div>

              <div>
                <dt>Detection Date</dt>
                <dd>{formatDate(s.first_detected || s.created_at)}</dd>
              </div>

              <div>
                <dt>Evidence Type</dt>
                <dd>{s.evidence_summary || s.metadata?.evidence_type || "Recurring payment confirmation"}</dd>
              </div>

              <div>
                <dt>Confidence &amp; Verification</dt>
                <dd className={confidence >= 85 ? "confidence-high" : "confidence-medium"}>
                  {confidence}% confidence · {s.status_verified_at ? "User Verified" : "Automated Classification"}
                </dd>
              </div>
            </dl>

            {statusEvidenceList.length > 0 && (
              <section className="modal-evidence-card" aria-label="Explainable detection">
                <header className="modal-evidence-header">
                  <h4>
                    <FaInfoCircle aria-hidden="true" /> Why SubSense AI Assigned This Status
                  </h4>
                </header>
                <ul className="modal-evidence-list">
                  {statusEvidenceList.map((reasonText, idx) => (
                    <li key={idx}>
                      <FaCheckCircle aria-hidden="true" /> <span>{reasonText}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}

        {renderSafeMetadataSection(s.metadata)}

        {s.unused_evidence && (
          <section className="modal-evidence-card">
            <header className="modal-evidence-header">
              <h4>
                <FaShieldAlt aria-hidden="true" /> Unused Subscription Evidence
              </h4>
              <div className="modal-confidence-wrapper">
                <span
                  className={`evidence-tag ${
                    s.unused_evidence.status_label === "Potentially unused"
                      ? "potentially-unused"
                      : "needs-review"
                  }`}
                >
                  {s.unused_evidence.status_label}
                </span>
                <span className="evidence-confidence-pill">
                  {s.unused_evidence.confidence_percentage}%
                </span>
              </div>
            </header>

            <p className="modal-evidence-reason-box">
              <strong>Reason:</strong> {s.unused_evidence.reason}
            </p>

            <dl className="modal-evidence-facts-grid">
              <div className="modal-evidence-fact-item">
                <dt>Last detected payment</dt>
                <dd>
                  {s.unused_evidence.last_detected_payment?.formatted_date || "Recent"}{" "}
                  {s.unused_evidence.last_detected_payment?.days_ago !== null
                    ? `(${s.unused_evidence.last_detected_payment?.days_ago} days ago)`
                    : ""}
                </dd>
              </div>
              <div className="modal-evidence-fact-item">
                <dt>Recurring payments</dt>
                <dd>
                  {s.unused_evidence.number_of_recurring_payments} cycle
                  {s.unused_evidence.number_of_recurring_payments === 1 ? "" : "s"}
                </dd>
              </div>
              <div className="modal-evidence-fact-item">
                <dt>Estimated annual cost</dt>
                <dd>{formatCurrency(s.unused_evidence.estimated_annual_cost, s.currency)}</dd>
              </div>
            </dl>

            {s.unused_evidence.evidence_found?.length > 0 && (
              <ul className="modal-evidence-list">
                {s.unused_evidence.evidence_found.map((ev, idx) => (
                  <li key={idx}>
                    <FaCheckCircle aria-hidden="true" /> <span>{ev}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        <div className="subscription-modal-actions">
          <Link to="/payments" className="gmail-original-link">
            View Payments History
          </Link>
          {emailLink && (
            <a
              className="gmail-original-link"
              href={emailLink}
              target={isMobileOrSmallScreen() ? "_self" : "_blank"}
              rel="noopener noreferrer"
              onClick={(e) => {
                openGmailSafely(emailLink, e);
              }}
              aria-label={`View in Gmail for ${s.service_name}`}
            >
              View in Gmail <FaExternalLinkAlt aria-hidden="true" />
            </a>
          )}
          {s.management_url && (
            <a
              className="manage-subscription-link"
              href={s.management_url}
              target="_blank"
              rel="noreferrer"
            >
              Manage Subscription <FaExternalLinkAlt aria-hidden="true" />
            </a>
          )}
        </div>
      </section>
    </div>
  );
}
