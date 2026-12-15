import { useMemo, useState } from "react";
import { useOutletContext } from "react-router-dom";
import { FaGoogle, FaPlus, FaSearch, FaSyncAlt } from "react-icons/fa";
import ExportButtons from "../components/dashboard/ExportButtons";
import PaymentTable from "../components/dashboard/PaymentTable";
import PaymentRailBreakdown from "../components/dashboard/PaymentRailBreakdown";
import NotificationBell from "../components/dashboard/NotificationBell";
import CurrencySelector from "../components/dashboard/CurrencySelector";
import AddSubscriptionModal from "../components/dashboard/AddSubscriptionModal";
import { startGmailConnection, syncGmailSubscriptions } from "../services/gmailApi";
import { ignorePayment, updatePayment } from "../services/paymentApi";
import { normalizeCurrency } from "../utils/currency";
import { useCurrency } from "../context/CurrencyContext";

const PAGE_SIZE = 20;

export default function PaymentsHistory() {
  const {
    dashboard,
    refreshDashboard,
    selectedAccount,
    selectedCurrency,
    onSelectCurrency,
  } = useOutletContext();
  const { baseCurrency, format } = useCurrency();
  const [search, setSearch] = useState("");
  const [type, setType] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [railFilter, setRailFilter] = useState("ALL");
  const [dateRange, setDateRange] = useState("all");
  const [sort, setSort] = useState("newest");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [page, setPage] = useState(1);
  const [syncing, setSyncing] = useState(false);
  const [syncResult, setSyncResult] = useState(null);
  const [filterTimestamp] = useState(() => Date.now());
  const [showAddModal, setShowAddModal] = useState(false);

  const isCreditOrRefund = (p) =>
    String(p?.transaction_direction || "").toUpperCase() === "CREDIT" ||
    ["refunded", "credit"].includes(String(p?.payment_status || "").toLowerCase()) ||
    ["REFUND", "REFUNDED", "CREDIT"].includes(String(p?.category || "").toUpperCase());

  const isExcludedFromSpending = (p) =>
    isCreditOrRefund(p) ||
    ["failed", "pending"].includes(String(p?.payment_status || "").toLowerCase());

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
    let debitCount = 0;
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
      debitCount++;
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
      total: debitCount,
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

        const matchType =
          type === "all" ||
          (type === "refund_credit"
            ? isCreditOrRefund(p)
            : type === "potential_recurring"
            ? !isExcludedFromSpending(p) &&
              Boolean(p.is_potential_recurring || p.recurring_classification === "POTENTIAL_RECURRING")
            : !isCreditOrRefund(p) &&
              (type === "subscription" || type === "recurring") &&
              (p.category === "SUBSCRIPTION" || p.payment_type === "subscription"));

        const rowRail = String(p.payment_rail || p.metadata?.payment_rail || "OTHER").toUpperCase();
        const matchRail =
          railFilter === "ALL" ||
          (Boolean(p.is_bank_transaction || p.payment_rail || p.metadata?.payment_rail) &&
            rowRail === railFilter);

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

        return matchSearch && matchType && matchRail && matchStatus && matchDateRange && matchCustom;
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

  const isConnected = Boolean(dashboard.gmail_connected);
  const hasData = payments.length > 0;

  return (
    <section className="dashboard-section payments-page">
      <header className="payments-topbar">
        <div className="payments-topbar-left">
          <h1>Payments</h1>
          {hasData && (
            <label className="payments-search">
              <FaSearch aria-hidden="true" />
              <input
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Search services or amounts..."
                aria-label="Search payments"
              />
            </label>
          )}
        </div>

        <div className="dashboard-user-actions payments-topbar-actions">
          <button
            className="btn-add-sub-header"
            onClick={() => setShowAddModal(true)}
            title="Add subscription manually"
          >
            <FaPlus aria-hidden="true" /> <span>Add Subscription</span>
          </button>
          <div className="dashboard-user" title={user.email || userName}>
            <i className="dashboard-user-avatar">
              {user.profile_picture ? (
                <img
                  src={user.profile_picture}
                  alt=""
                  referrerPolicy="no-referrer"
                />
              ) : (
                userName.charAt(0).toUpperCase()
              )}
            </i>
            <span>{userName}</span>
          </div>
          <CurrencySelector
            currentCurrency={currency}
            onCurrencyChange={onSelectCurrency}
          />
          <NotificationBell />
        </div>
      </header>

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
              <span>Total Payments</span>
              <strong>{categoryCounts.total}</strong>
              <small>All detected transactions</small>
            </article>

            <article className="payment-summary-card spending-card">
              <span>Total Spending</span>
              <strong>{format(categoryCounts.total_spend, currency)}</strong>
              <small>Across all payments</small>
            </article>

            <article className="payment-summary-card subscription-card">
              <span>Subscription Payments</span>
              <strong>{categoryCounts.subscription}</strong>
              <small>{format(categoryCounts.subscription_spend, currency)} recurring</small>
            </article>
          </div>

          <PaymentRailBreakdown
            selectedRail={railFilter}
            onSelectRail={(nextRail) => {
              setRailFilter(nextRail);
              setPage(1);
            }}
            statusFilter={statusFilter}
            refreshKey={`${payments.length}-${dashboard?.last_synced_at || ""}`}
          />

          <div className="payment-filters">
            <div className="payment-filter-controls">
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
                <option value="potential_recurring">Potential Recurring{categoryCounts.potential_recurring > 0 ? ` (${categoryCounts.potential_recurring})` : ""}</option>
                <option value="refund_credit">Refunds &amp; Credits{categoryCounts.refund_credit > 0 ? ` (${categoryCounts.refund_credit})` : ""}</option>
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

      <AddSubscriptionModal
        isOpen={showAddModal}
        onClose={() => setShowAddModal(false)}
        onAdded={refreshDashboard}
      />
    </section>
  );
}
