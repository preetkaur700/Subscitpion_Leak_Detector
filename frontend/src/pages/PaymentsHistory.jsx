import { useEffect, useMemo, useRef, useState } from "react";
import { Link, NavLink, useNavigate, useOutletContext } from "react-router-dom";
import { FaGoogle, FaPlus, FaSearch, FaSyncAlt } from "react-icons/fa";
import { FiChevronDown, FiLogOut, FiSettings, FiCreditCard, FiCalendar, FiCheckCircle, FiDollarSign, FiFileText, FiLayers, FiBarChart2, FiRepeat, FiCpu, FiGrid } from "react-icons/fi";
import ExportButtons from "../components/dashboard/ExportButtons";
import PaymentTable from "../components/dashboard/PaymentTable";
import NotificationBell from "../components/dashboard/NotificationBell";
import PageHeader from "../components/dashboard/PageHeader";
import CurrencySelector from "../components/dashboard/CurrencySelector";
import AddSubscriptionModal from "../components/dashboard/AddSubscriptionModal";
import { startGmailConnection, syncGmailSubscriptions } from "../services/gmailApi";
import { ignorePayment, updatePayment } from "../services/paymentApi";
import { normalizeCurrency } from "../utils/currency";
import { useCurrency } from "../context/CurrencyContext";
import { logoutUser } from "../services/apiClient";

const PAGE_SIZE = 20;

const isCreditOrRefund = (payment) =>
  String(payment?.transaction_direction || "").toUpperCase() === "CREDIT" ||
  ["refunded", "credit"].includes(String(payment?.payment_status || "").toLowerCase()) ||
  ["REFUND", "REFUNDED", "CREDIT"].includes(String(payment?.category || "").toUpperCase());

const isExcludedFromSpending = (payment) =>
  isCreditOrRefund(payment) ||
  ["failed", "pending"].includes(String(payment?.payment_status || "").toLowerCase());

export default function PaymentsHistory() {
  const {
    dashboard,
    refreshDashboard,
    selectedAccount,
    selectedCurrency,
    onSelectCurrency,
    onToggleSidebar,
  } = useOutletContext();
  const navigate = useNavigate();
  const { baseCurrency, format } = useCurrency();
  const [search, setSearch] = useState("");
  const [type, setType] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [dateRange, setDateRange] = useState("all");
  const [sort, setSort] = useState("newest");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [page, setPage] = useState(1);
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState(null);
  const [filterTimestamp] = useState(() => Date.now());
  const [showAddModal, setShowAddModal] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const profileDropdownRef = useRef(null);

  const payments = useMemo(() => {
    const debits = dashboard.payment_history || [];
    const credits = dashboard.refunds_and_credits || [];
    const nonCompleted = dashboard.non_completed_payments || [];
    return [...debits, ...credits, ...nonCompleted].sort(
      (a, b) => new Date(b.payment_date || b.created_at) - new Date(a.payment_date || a.created_at)
    );
  }, [dashboard.payment_history, dashboard.refunds_and_credits, dashboard.non_completed_payments]);
  const currency = normalizeCurrency(
    baseCurrency || selectedCurrency || dashboard.fx_metadata?.base_currency || payments[0]?.currency
  );
  const user = dashboard.user || {};
  const userName = user.name || user.email?.split("@")[0] || "User";
  const userEmail = user.email || "";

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

  const enrichedPayments = useMemo(() => {
    const history = new Map();
    return [...payments]
      .sort(
        (a, b) =>
          new Date(a.payment_date || a.created_at) -
          new Date(b.payment_date || b.created_at)
      )
      .map((payment) => {
        const key = String(payment.service_name || "").trim().toLowerCase();
        const previous = history.get(key) || [];
        const average =
          previous.reduce((sum, item) => sum + Number(item.amount || 0), 0) /
          previous.length;
        const priorRecurring = [...previous]
          .reverse()
          .find((item) => item.payment_type === "subscription");
        const value = Number(payment.amount || 0);

        const annotated = {
          ...payment,
          unusual_amount: previous.length >= 2 && value > average * 1.5,
          prior_amount: priorRecurring ? Number(priorRecurring.amount) : null,
          price_change: priorRecurring
            ? value - Number(priorRecurring.amount)
            : null,
          average_amount: average,
        };

        history.set(key, [...previous, payment]);
        return annotated;
      });
  }, [payments]);

  const categoryCounts = useMemo(() => {
    let subCount = 0;
    let potentialRecurringCount = 0;
    let refundCreditCount = 0;
    let subSpend = 0;
    let totalSpend = 0;

    for (const p of payments) {
      if (isCreditOrRefund(p)) {
        refundCreditCount++;
        continue;
      }
      if (isExcludedFromSpending(p)) {
        continue;
      }

      const val =
        p.converted_amount !== undefined && p.converted_amount !== null
          ? Number(p.converted_amount) || 0
          : Number(p.amount || 0);
      totalSpend += val;

      if (p.category === "SUBSCRIPTION" || p.payment_type === "subscription") {
        subCount++;
        subSpend += val;
      }
      if (p.is_potential_recurring || p.recurring_classification === "POTENTIAL_RECURRING") {
        potentialRecurringCount++;
      }
    }

    return {
      total: payments.length,
      subscription: subCount,
      potential_recurring: potentialRecurringCount,
      refund_credit: refundCreditCount,
      total_spend: totalSpend,
      subscription_spend: subSpend,
    };
  }, [payments]);

  const filtered = useMemo(() => {
    return enrichedPayments
      .filter((p) => {
        const matchSearch = [
          p.service_name,
          p.amount,
          p.currency,
          p.category,
          p.billing_cycle,
          p.source,
          p.payment_rail,
          p.upi_reference,
          p.upi_vpa,
          p.payment_id,
          p.payment_status,
          p.recurring_classification,
          p.narration_summary,
        ]
          .filter(Boolean)
          .join(" ")
          .toLowerCase()
          .includes(search.toLowerCase());

        const isSubscriptionPayment =
          p.category === "SUBSCRIPTION" || p.payment_type === "subscription";
        const isPotentialRecurringPayment = Boolean(
          p.is_potential_recurring ||
          p.recurring_classification === "POTENTIAL_RECURRING" ||
          p.metadata?.recurring_classification === "POTENTIAL_RECURRING"
        );
        const matchType =
          type === "all" ||
          (type === "subscription" && !isCreditOrRefund(p) && isSubscriptionPayment) ||
          (type === "one_time" &&
            !isCreditOrRefund(p) &&
            !isSubscriptionPayment &&
            !isPotentialRecurringPayment);

        const rowStatus = String(
          p.payment_status ||
            (String(p.category || "").toUpperCase().includes("REFUND") ? "refunded" : "completed")
        ).toLowerCase();
        const matchStatus = statusFilter === "all" || rowStatus === statusFilter;

        const paymentTime = new Date(p.payment_date || p.created_at).getTime();
        const age = filterTimestamp - paymentTime;
        const matchDateRange =
          dateRange === "all" ||
          dateRange === "custom" ||
          (dateRange === "today"
            ? age < 86400000
            : dateRange === "week"
            ? age < 604800000
            : age < 2592000000);

        const matchCustom =
          dateRange !== "custom" ||
          ((!fromDate ||
            paymentTime >= new Date(`${fromDate}T00:00:00`).getTime()) &&
            (!toDate || paymentTime <= new Date(`${toDate}T23:59:59`).getTime()));

        return matchSearch && matchType && matchStatus && matchDateRange && matchCustom;
      })
      .sort((a, b) => {
        if (sort === "newest") {
          return (
            new Date(b.payment_date || b.created_at) -
            new Date(a.payment_date || a.created_at)
          );
        }
        if (sort === "oldest") {
          return (
            new Date(a.payment_date || a.created_at) -
            new Date(b.payment_date || b.created_at)
          );
        }
        if (sort === "highest") {
          return Number(b.amount || 0) - Number(a.amount || 0);
        }
        if (sort === "lowest") {
          return Number(a.amount || 0) - Number(b.amount || 0);
        }
        return (a.service_name || "").localeCompare(b.service_name || "");
      });
  }, [
    enrichedPayments,
    search,
    type,
    statusFilter,
    dateRange,
    sort,
    fromDate,
    toDate,
    filterTimestamp,
  ]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, totalPages);
  const pagePayments = filtered.slice(
    (currentPage - 1) * PAGE_SIZE,
    currentPage * PAGE_SIZE
  );

  async function refreshFromGmail() {
    if (syncing) return;
    setSyncing(true);
    setSyncResult(null);
    try {
      const targetAccount = selectedAccount || dashboard?.active_account || null;
      const result = await syncGmailSubscriptions(targetAccount);
      setSyncResult(result);
      await refreshDashboard();
    } catch (error) {
      if (error.code === "AUTH_EXPIRED") {
        setSyncResult({
          error: true,
          code: "AUTH_EXPIRED",
          message: "Reconnect Gmail to resume syncing.",
          email: error.email || selectedAccount,
        });
      } else {
        setSyncResult({
          error: true,
          message: "We couldn't sync Gmail right now. Please try again.",
        });
      }
    } finally {
      setSyncing(false);
    }
  }

  async function handleIgnore(payment) {
    if (
      !window.confirm(
        `Ignore ${payment.service_name}? The original Gmail email will not be deleted.`
      )
    ) {
      return;
    }
    try {
      await ignorePayment(payment.id);
      await refreshDashboard();
    } catch (error) {
      window.alert(error.message);
    }
  }

  async function handlePaymentUpdate(id, updates) {
    await updatePayment(id, updates);
    await refreshDashboard();
  }

  function resetPaymentFilters() {
    setSearch("");
    setType("all");
    setStatusFilter("all");
    setDateRange("all");
    setSort("newest");
    setFromDate("");
    setToDate("");
    setPage(1);
  }

  const isConnected = Boolean(dashboard.gmail_connected);
  const hasData = payments.length > 0;

  return (
    <section className="dashboard-section payments-page">
      <PageHeader title="Payments" subtitle="Track and manage all your payments in one place." Icon={FiCreditCard} onToggleSidebar={onToggleSidebar}>
            <CurrencySelector
              currentCurrency={currency}
              onCurrencyChange={onSelectCurrency}
            />
            <div className="payments-notification-control"><NotificationBell /></div>
            <div className="header-profile-dropdown-wrap" ref={profileDropdownRef}>
              <button
                type="button"
                className="header-user-pill"
                onClick={() => setProfileMenuOpen((open) => !open)}
                aria-expanded={profileMenuOpen}
                aria-haspopup="menu"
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
      </PageHeader>

      <section className="payments-hero" aria-label="Payments overview">
        <div className="payments-hero-copy">
          <span className="payments-hero-kicker">PAYMENTS OVERVIEW</span>
          <h2>Your Payments at a Glance</h2>
          <p>All your transactions, spending and subscriptions</p>
        </div>
        <div className="payments-hero-art" aria-hidden="true">
          <span className="payments-hero-orbit" />
          <span className="payments-hero-coin payments-hero-coin-one" />
          <span className="payments-hero-coin payments-hero-coin-two" />
          <FiFileText className="payments-receipt" />
          <FiCheckCircle className="payments-receipt-check" />
        </div>
        <button type="button" className="payments-hero-action" onClick={() => setShowAddModal(true)}>
          <FaPlus aria-hidden="true" /> Add Subscription
        </button>
      </section>

      {!isConnected && (
        <div className="gmail-alert-banner">
          <div className="gmail-alert-content">
            <FaGoogle className="gmail-alert-icon" aria-hidden="true" />
            <div>
              <strong>Connect Gmail for Automatic Detection</strong>
              <p>
                Connect your Gmail account to automatically scan receipts, detect renewals, and track recurring charges.
              </p>
            </div>
          </div>
          <button
            className="connect-prompt-btn-sm"
            onClick={async () => {
              try {
                const { authorizationUrl } = await startGmailConnection();
                window.location.assign(authorizationUrl);
              } catch (e) {
                alert(e.message);
              }
            }}
          >
            <FaGoogle aria-hidden="true" /> Connect Gmail
          </button>
        </div>
      )}

      {!hasData ? (
        <article className="dashboard-card dashboard-empty-hero">
          <div className="empty-hero-icon">
            <FaGoogle aria-hidden="true" />
          </div>
          <h2>No Payments Detected Yet</h2>
          <p className="empty-hero-sub">
            {isConnected
              ? "Your Gmail is connected, but no payment receipts have been detected yet. Sync Gmail or add a subscription manually."
              : "Connect your Gmail account so SubSense AI can detect payment receipts automatically, or add your subscriptions manually."}
          </p>
          <div className="empty-hero-buttons">
            {!isConnected ? (
              <button
                className="btn-primary-gradient"
                onClick={async () => {
                  try {
                    const { authorizationUrl } = await startGmailConnection();
                    window.location.assign(authorizationUrl);
                  } catch (e) {
                    alert(e.message);
                  }
                }}
              >
                <FaGoogle aria-hidden="true" /> Connect Gmail
              </button>
            ) : (
              <button className="btn-primary-gradient" onClick={refreshFromGmail} disabled={syncing}>
                <FaSyncAlt className={syncing ? "spin-icon" : ""} aria-hidden="true" />{" "}
                {syncing ? "Scanning Receipts..." : "Sync Gmail Now"}
              </button>
            )}
            <button
              className="btn-secondary-outline"
              onClick={() => setShowAddModal(true)}
            >
              <FaPlus aria-hidden="true" /> Add Subscription
            </button>
          </div>
        </article>
      ) : (
        <>
          <div className="payment-summary-grid">
            <article className="payment-summary-card">
              <div className="payment-summary-label"><span className="payment-summary-icon"><FiDollarSign /></span><span>Total Payments</span></div>
              <strong>{categoryCounts.total}</strong>
              <small>All detected transactions</small>
            </article>

            <article className="payment-summary-card spending-card">
              <div className="payment-summary-label"><span className="payment-summary-icon"><FiLayers /></span><span>Total Spending</span></div>
              <strong>{format(categoryCounts.total_spend, currency)}</strong>
              <small>Across all payments</small>
            </article>

            <article className="payment-summary-card subscription-card">
              <div className="payment-summary-label"><span className="payment-summary-icon"><FiCalendar /></span><span>Subscription Payments</span></div>
              <strong>{categoryCounts.subscription}</strong>
              <small>{format(categoryCounts.subscription_spend, currency)} recurring</small>
            </article>
          </div>

          <div className="payment-filters">
            <div className="payment-filters-heading">
              <strong>Filters &amp; Search</strong>
              <span>Find and manage transactions</span>
              <button type="button" className="payments-mobile-reset" onClick={resetPaymentFilters}>Reset</button>
            </div>
            <div className="payment-filter-controls">
              <label className="payments-search">
                <FaSearch aria-hidden="true" />
                <input value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} placeholder="Search services or amounts..." aria-label="Search payments" />
              </label>
              <select
                value={type}
                aria-label="Filter by payment type"
                onChange={(e) => {
                  setType(e.target.value);
                  setPage(1);
                }}
              >
                <option value="all">All Types</option>
                <option value="subscription">Subscription</option>
                <option value="one_time">One-time payment</option>
              </select>

              <select
                value={statusFilter}
                aria-label="Filter by payment status"
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
              >
                <option value="all">All Statuses</option>
                <option value="completed">Completed</option>
                <option value="pending">Pending</option>
                <option value="failed">Failed</option>
                <option value="refunded">Refunded</option>
              </select>

              <select
                value={dateRange}
                aria-label="Filter by date range"
                onChange={(e) => {
                  const next = e.target.value;
                  setDateRange(next);
                  if (next !== "custom") {
                    setFromDate("");
                    setToDate("");
                  }
                  setPage(1);
                }}
              >
                <option value="all">All Dates</option>
                <option value="today">Today</option>
                <option value="week">Last 7 Days</option>
                <option value="month">Last 30 Days</option>
                <option value="custom">Custom Range</option>
              </select>

              {dateRange === "custom" && (
                <div className="payment-date-range-inputs" role="group" aria-label="Custom date range">
                  <input
                    type="date"
                    aria-label="Start date"
                    value={fromDate}
                    onChange={(e) => {
                      setFromDate(e.target.value);
                      setPage(1);
                    }}
                  />
                  <span aria-hidden="true">–</span>
                  <input
                    type="date"
                    aria-label="End date"
                    value={toDate}
                    onChange={(e) => {
                      setToDate(e.target.value);
                      setPage(1);
                    }}
                  />
                </div>
              )}

              <select
                value={sort}
                aria-label="Sort payments"
                onChange={(e) => {
                  setSort(e.target.value);
                  setPage(1);
                }}
              >
                <option value="newest">Newest</option>
                <option value="oldest">Oldest</option>
                <option value="highest">Highest Amount</option>
                <option value="lowest">Lowest Amount</option>
              </select>
            </div>

            <div className="payment-filter-actions">
              <button
                type="button"
                className="gmail-refresh-btn"
                onClick={refreshFromGmail}
                disabled={syncing}
              >
                <FaSyncAlt className={syncing ? "spin-icon" : ""} aria-hidden="true" />
                <span>{syncing ? "Refreshing..." : "Refresh Gmail"}</span>
              </button>

              <ExportButtons payments={filtered} />
            </div>
          </div>

          {syncResult && (
            <div
              className={`sync-result ${syncResult.error ? "sync-result-error" : ""}`}
            >
              {syncResult.error ? (
                <>
                  <span>{syncResult.message}</span>
                  {syncResult.code === "AUTH_EXPIRED" && (
                    <button
                      className="connect-prompt-btn-sm"
                      onClick={async () => {
                        try {
                          const { authorizationUrl } = await startGmailConnection();
                          window.location.assign(authorizationUrl);
                        } catch (e) {
                          alert(e.message);
                        }
                      }}
                    >
                      Reconnect Gmail
                    </button>
                  )}
                </>
              ) : (
                (syncResult.new_payments ?? 0) > 0
                  ? `Gmail sync completed — ${syncResult.total_emails ?? 0} emails scanned, ${syncResult.new_payments} new payment(s) added${syncResult.duplicates_skipped > 0 ? `, ${syncResult.duplicates_skipped} duplicate(s) skipped` : ""}.`
                  : "Gmail sync completed — No new payment receipts detected."
              )}
            </div>
          )}

          <PaymentTable
            payments={pagePayments}
            allPayments={payments}
            gmailEmail={
              selectedAccount && selectedAccount !== "all"
                ? selectedAccount
                : dashboard.active_account || dashboard.connected_email
            }
            onIgnore={handleIgnore}
            onUpdate={handlePaymentUpdate}
            onConfirmSubscription={refreshDashboard}
          />

          <div className="payments-pagination">
            <span>
              Showing{" "}
              {filtered.length ? (currentPage - 1) * PAGE_SIZE + 1 : 0}–
              {Math.min(currentPage * PAGE_SIZE, filtered.length)} of{" "}
              {filtered.length} payments
            </span>
            <div className="pagination-controls">
              <button
                type="button"
                disabled={currentPage === 1}
                onClick={() => setPage(currentPage - 1)}
              >
                ← Previous
              </button>
              <span>
                {currentPage} / {totalPages}
              </span>
              <button
                type="button"
                disabled={currentPage === totalPages}
                onClick={() => setPage(currentPage + 1)}
              >
                Next →
              </button>
            </div>
          </div>
        </>
      )}

      <nav className="payments-mobile-bottom-nav" aria-label="Mobile navigation">
        {[
          { to: "/dashboard", label: "Dashboard", Icon: FiGrid, end: true },
          { to: "/payments", label: "Payments", Icon: FiCreditCard },
          { to: "/subscriptions", label: "Subscriptions", Icon: FiRepeat },
          { to: "/analytics", label: "Analytics", Icon: FiBarChart2 },
          { to: "/insights", label: "AI Insights", Icon: FiCpu },
        ].map(({ to, label, Icon, end }) => (
          <NavLink key={to} to={to} end={end} className={({ isActive }) => `payments-mobile-nav-item${isActive ? " is-active" : ""}`}>
            <Icon aria-hidden="true" />
            <span>{label}</span>
          </NavLink>
        ))}
      </nav>

      <AddSubscriptionModal
        isOpen={showAddModal}
        onClose={() => setShowAddModal(false)}
        onAdded={refreshDashboard}
      />
    </section>
  );
}
