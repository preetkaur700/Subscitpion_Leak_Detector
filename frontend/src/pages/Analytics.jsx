import { useCallback, useEffect, useRef, useState } from "react";
import { useOutletContext } from "react-router-dom";
import { FaCalendarAlt, FaChartLine, FaPlus, FaSyncAlt } from "react-icons/fa";
import NotificationBell from "../components/dashboard/NotificationBell";
import CurrencySelector from "../components/dashboard/CurrencySelector";
import AddSubscriptionModal from "../components/dashboard/AddSubscriptionModal";
import { startGmailConnection, syncGmailSubscriptions } from "../services/gmailApi";
import { enableManualUsageTracking, getUsageAnalytics, recordUsageActivity } from "../services/usageApi";
import { normalizeCurrency } from "../utils/currency";
import { useCurrency } from "../context/CurrencyContext";
import { daysUntilCalendarDate } from "../utils/dateFormat";
import "../styles/usageAnalytics.css";

const PERIODS = [
  ["7", "Last 7 days"],
  ["30", "Last 30 days"],
  ["3", "Last 3 months"],
  ["6", "Last 6 months"],
  ["12", "Last 12 months"],
  ["all", "All time"],
];
const USAGE_STATUSES = ["Frequently Used", "Occasionally Used", "Rarely Used", "No Activity Recorded", "Usage Data Unavailable"];
const ACTIVE_STATUSES = new Set(["active"]);
const LOW_USAGE_STATUSES = new Set(["Rarely Used", "No Activity Recorded"]);

function dateToday() {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function categoryLabel(value) {
  const text = String(value || "").trim();
  if (!text || ["subscription", "subscriptions", "other", "unknown"].includes(text.toLowerCase())) return "Other";
  return text;
}

function renewalLabel(date) {
  if (!date) return "Not detected";
  const days = daysUntilCalendarDate(date);
  if (days === null) return "Not detected";
  if (days < 0) return "Date passed";
  if (days === 0) return "Today";
  return `In ${days} day${days === 1 ? "" : "s"}`;
}

function serviceInitials(name = "") {
  return String(name).trim().split(/\s+/).slice(0, 2).map((part) => part[0] || "").join("").toUpperCase() || "?";
}

function convertAmount(value, fromCurrency, targetCurrency, convert) {
  if (value == null || !Number.isFinite(Number(value))) return null;
  if (normalizeCurrency(fromCurrency) === normalizeCurrency(targetCurrency)) return Number(value);
  if (!convert) return null;
  const converted = convert(Number(value), fromCurrency);
  return converted == null || !Number.isFinite(Number(converted)) ? null : Number(converted);
}

export default function Analytics() {
  const { dashboard = {}, refreshDashboard, selectedCurrency, onSelectCurrency } = useOutletContext();
  const { baseCurrency, format, convert } = useCurrency();
  const [period, setPeriod] = useState("30");
  const [paymentPeriod, setPaymentPeriod] = useState("6");
  const [usageData, setUsageData] = useState({ subscriptions: [] });
  const requestSequence = useRef(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [trackingBusy, setTrackingBusy] = useState(null);
  const [activeLogId, setActiveLogId] = useState(null);
  const [activityDate, setActivityDate] = useState(dateToday);
  const [activityMessage, setActivityMessage] = useState("");
  const [showAddModal, setShowAddModal] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const currency = normalizeCurrency(baseCurrency || selectedCurrency || dashboard.fx_metadata?.base_currency || "INR");
  const money = (value) => value == null ? "—" : format(value, currency);

  const loadUsage = useCallback(async () => {
    const requestId = ++requestSequence.current;
    try {
      const result = await getUsageAnalytics(period);
      if (requestId === requestSequence.current) {
        setUsageData(result);
        setLoadError("");
      }
    } catch (error) {
      if (requestId === requestSequence.current) setLoadError(error.message || "Unable to load usage analytics.");
    } finally {
      if (requestId === requestSequence.current) setLoading(false);
    }
  }, [period]);

  useEffect(() => {
    // Fetch results update state asynchronously; the initial state is declared above.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadUsage();
  }, [loadUsage]);

  const subscriptions = (usageData.subscriptions || []).map((subscription) => {
    const monthly = convertAmount(subscription.monthly_cost, subscription.currency, currency, convert);
    return {
      ...subscription,
      category_label: categoryLabel(subscription.category),
      display_monthly_cost: monthly,
      display_yearly_cost: monthly == null ? null : monthly * 12,
      display_cost_per_active_day: convertAmount(subscription.cost_per_active_day, subscription.currency, currency, convert),
    };
  });

  const categories = [...new Set(subscriptions.map((s) => s.category_label))].sort();
  const filteredSubscriptions = subscriptions.filter((subscription) =>
    (categoryFilter === "all" || subscription.category_label === categoryFilter) &&
    (statusFilter === "all" || subscription.usage_status === statusFilter)
  );

  const analytics = (() => {
    const active = subscriptions.filter((s) => ACTIVE_STATUSES.has(s.status));
    const activeWithCost = active.filter((s) => s.display_monthly_cost != null);
    const monthly = activeWithCost.reduce((sum, s) => sum + s.display_monthly_cost, 0);
    const counts = Object.fromEntries(USAGE_STATUSES.map((status) => [status, active.filter((s) => s.usage_status === status).length]));
    const lowUsage = active.filter((s) => LOW_USAGE_STATUSES.has(s.usage_status) && s.display_monthly_cost != null);
    const lowUsageMonthly = lowUsage.reduce((sum, s) => sum + s.display_monthly_cost, 0);
    const measured = active.filter((s) => s.tracking_enabled && s.active_days > 0);
    const mostUsed = [...measured].sort((a, b) => b.active_days - a.active_days)[0] || null;
    const upcomingLowUsage = lowUsage.find((s) => {
      const days = daysUntilCalendarDate(s.next_renewal_date);
      return days !== null && days >= 0 && days <= 30;
    }) || null;
    return { active, monthly, annual: monthly * 12, counts, lowUsage, lowUsageMonthly, measured, mostUsed, upcomingLowUsage };
  })();

  const paymentAnalytics = (() => {
    const now = new Date();
    const days = paymentPeriod === "3" ? 90 : paymentPeriod === "6" ? 183 : paymentPeriod === "12" ? 365 : Number(paymentPeriod);
    const start = paymentPeriod === "all" ? null : new Date(now.getTime() - (days - 1) * 86400000);
    const payments = (dashboard.payment_history || []).filter((payment) => {
      const date = new Date(payment.payment_date || payment.created_at);
      return !Number.isNaN(date.getTime()) && (!start || date >= start) && date <= now;
    });
    const categories = new Map();
    const vendors = new Map();
    let total = 0;
    const datedPayments = [];
    for (const payment of payments) {
      const value = convertAmount(payment.amount, payment.currency, currency, convert);
      if (value == null) continue;
      total += value;
      datedPayments.push({ payment, value });
      let metadata = payment.metadata;
      if (typeof metadata === "string") { try { metadata = JSON.parse(metadata); } catch { metadata = {}; } }
      const category = categoryLabel(payment.spending_category || metadata?.merchant_category || metadata?.bank_category || payment.category);
      const merchant = payment.service_name || "Unknown service";
      categories.set(category, (categories.get(category) || 0) + value);
      vendors.set(merchant, (vendors.get(merchant) || 0) + value);
    }
    return {
      total,
      count: payments.length,
      categories: [...categories.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5),
      vendors: [...vendors.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5),
      highest: [...datedPayments].sort((a, b) => b.value - a.value)[0] || null,
      lowest: [...datedPayments].sort((a, b) => a.value - b.value)[0] || null,
      upcoming: subscriptions.filter((subscription) => {
        const daysUntilRenewal = daysUntilCalendarDate(subscription.next_renewal_date);
        return ACTIVE_STATUSES.has(subscription.status) && daysUntilRenewal !== null && daysUntilRenewal >= 0 && daysUntilRenewal <= 30;
      }).map((subscription) => ({
        ...subscription,
        display_charge: convertAmount(subscription.amount, subscription.currency, currency, convert),
      })),
      current: (dashboard.payment_history || []).filter((payment) => {
        const date = new Date(payment.payment_date || payment.created_at);
        return !Number.isNaN(date.getTime()) && date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth();
      }).reduce((sum, payment) => sum + (convertAmount(payment.amount, payment.currency, currency, convert) || 0), 0),
      previous: (dashboard.payment_history || []).filter((payment) => {
        const date = new Date(payment.payment_date || payment.created_at);
        const previousMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        return !Number.isNaN(date.getTime()) && date.getFullYear() === previousMonth.getFullYear() && date.getMonth() === previousMonth.getMonth();
      }).reduce((sum, payment) => sum + (convertAmount(payment.amount, payment.currency, currency, convert) || 0), 0),
    };
  })();

  async function connectGmail() {
    try {
      const { authorizationUrl } = await startGmailConnection();
      window.location.assign(authorizationUrl);
    } catch (error) {
      window.alert(error.message || "Unable to start Gmail connection.");
    }
  }

  async function refreshData() {
    if (syncing) return;
    setSyncing(true);
    try {
      if (dashboard.gmail_connected) await syncGmailSubscriptions(dashboard.active_account || null);
      await refreshDashboard();
      await loadUsage();
    } catch (error) {
      window.alert(error.message || "Unable to refresh subscription data.");
    } finally {
      setSyncing(false);
    }
  }

  async function startTracking(subscription) {
    setTrackingBusy(subscription.id);
    setActivityMessage("");
    try {
      await enableManualUsageTracking(subscription.id);
      await loadUsage();
      setActivityMessage(`Manual tracking started for ${subscription.service_name}.`);
    } catch (error) {
      setActivityMessage(error.message || "Unable to start tracking.");
    } finally {
      setTrackingBusy(null);
    }
  }

  async function saveActivity(event, subscription) {
    event.preventDefault();
    setTrackingBusy(subscription.id);
    setActivityMessage("");
    try {
      await recordUsageActivity(subscription.id, {
        activity_date: activityDate,
      });
      setActiveLogId(null);
      setActivityMessage(`Usage recorded for ${subscription.service_name}.`);
      await loadUsage();
    } catch (error) {
      setActivityMessage(error.message || "Unable to record usage.");
    } finally {
      setTrackingBusy(null);
    }
  }

  const isConnected = Boolean(dashboard.gmail_connected);
  const periodLabel = PERIODS.find(([key]) => key === period)?.[1] || "Selected period";

  return (
    <section className="dashboard-section analytics-dashboard usage-analytics">
      <header className="analytics-heading usage-analytics-heading">
        <div>
          <h2>Subscription intelligence</h2>
          <h1>Spending &amp; usage analytics</h1>
          <p>See recurring costs alongside activity you record. Payments never stand in for app usage.</p>
        </div>
        <div className="dashboard-user-actions">
          <button type="button" className="btn-add-sub-header" onClick={() => setShowAddModal(true)} title="Add subscription manually">
            <FaPlus aria-hidden="true" /> <span>Add Subscription</span>
          </button>
          <button type="button" className="subscription-refresh-btn analytics-refresh-btn" onClick={refreshData} disabled={syncing}>
            <FaSyncAlt className={syncing ? "usage-spin" : ""} aria-hidden="true" />
            <span>{syncing ? "Refreshing…" : "Refresh"}</span>
          </button>
          <CurrencySelector currentCurrency={currency} onCurrencyChange={onSelectCurrency} />
          <NotificationBell />
        </div>
      </header>

      {!isConnected && (
        <div className="usage-source-note">
          <span>Payment history can still sync through other sources. Gmail receipts are billing evidence only; they do not reveal app activity.</span>
          <button type="button" onClick={connectGmail}>Connect Gmail for payment detection</button>
        </div>
      )}

      <div className="usage-toolbar">
        <label>
          <span>Activity period</span>
          <select value={period} onChange={(event) => { setLoading(true); setPeriod(event.target.value); }}>
            {PERIODS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label>
          <span>Category</span>
          <select value={categoryFilter} onChange={(event) => setCategoryFilter(event.target.value)}>
            <option value="all">All categories</option>
            {categories.map((category) => <option key={category} value={category}>{category}</option>)}
          </select>
        </label>
        <label>
          <span>Usage status</span>
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
            <option value="all">All usage statuses</option>
            {USAGE_STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
          </select>
        </label>
      </div>

      {loadError && <div className="usage-error" role="alert">{loadError}</div>}

      <div className="usage-summary-grid" aria-label="Subscription spending summary">
        <article><span>Active subscriptions</span><strong>{analytics.active.length}</strong><small>Active status only</small></article>
        <article><span>Monthly subscription cost</span><strong>{money(analytics.monthly)}</strong><small>Known billing cycles only</small></article>
        <article><span>Estimated yearly cost</span><strong>{money(analytics.annual)}</strong><small>Current monthly run rate × 12</small></article>
        <article className="usage-savings-summary"><span>Low-usage cost to review</span><strong>{money(analytics.lowUsageMonthly)}<small> / month</small></strong><small>Possible annual savings: {money(analytics.lowUsageMonthly * 12)} · not guaranteed</small></article>
      </div>

      <section className="usage-status-overview" aria-label={`Usage overview for ${periodLabel}`}>
        {USAGE_STATUSES.map((status) => (
          <button key={status} type="button" className={`usage-status-count ${statusFilter === status ? "is-selected" : ""}`} onClick={() => setStatusFilter(statusFilter === status ? "all" : status)}>
            <strong>{analytics.counts[status] || 0}</strong><span>{status}</span>
          </button>
        ))}
      </section>

      <section className="usage-insights" aria-labelledby="usage-insights-title">
        <div className="usage-section-heading">
          <div><h2 id="usage-insights-title"><FaChartLine aria-hidden="true" /> Data-backed insights</h2><p>Generated from your subscription and manually recorded activity data.</p></div>
        </div>
        <div className="usage-insight-list" aria-live="polite">
          {analytics.lowUsage.length > 0 && <p>You are paying {money(analytics.lowUsageMonthly)} per month for subscriptions marked rarely used or with no activity recorded. Review them before cancelling.</p>}
          {analytics.mostUsed && <p>Your most-used subscription in {periodLabel.toLowerCase()} is {analytics.mostUsed.service_name}, with {analytics.mostUsed.active_days} recorded active days.</p>}
          {analytics.active.length > 0 && <p>Your current subscription run rate is about {money(analytics.annual)} per year, compared with {money(analytics.monthly)} for one month.</p>}
          {analytics.upcomingLowUsage && <p>{analytics.upcomingLowUsage.service_name} has low recorded activity and renews {renewalLabel(analytics.upcomingLowUsage.next_renewal_date).toLowerCase()}. Review it before renewal; any savings depend on your decision and cancellation terms.</p>}
          {!analytics.lowUsage.length && !analytics.mostUsed && !analytics.active.length && <p>There is not enough subscription or recorded activity data to create an insight yet.</p>}
        </div>
      </section>

      <section className="usage-analysis-section" aria-labelledby="subscription-usage-title">
        <div className="usage-section-heading">
          <div><h2 id="subscription-usage-title">Subscription-wise analysis</h2><p>Costs come from billing records. Usage comes only from activity you recorded.</p></div>
          <span>{filteredSubscriptions.length} of {subscriptions.length} subscriptions</span>
        </div>

        {loading ? <p className="usage-empty">Loading subscription analytics…</p> : !subscriptions.length ? (
          <div className="usage-empty"><strong>No subscriptions found yet.</strong><span>Add a subscription or sync your authorized payment sources. Usage tracking remains separate.</span></div>
        ) : !filteredSubscriptions.length ? (
          <p className="usage-empty">No subscriptions match these filters.</p>
        ) : (
          <div className="usage-subscription-list">
            {filteredSubscriptions.map((subscription) => {
              const days = Number(subscription.active_days) || 0;
              const periodDays = subscription.usage_period_days || (period === "7" ? 7 : period === "30" ? 30 : period === "3" ? 90 : period === "6" ? 183 : period === "12" ? 365 : Math.max(7, days));
              const usagePercent = subscription.tracking_enabled ? Math.min(100, (days / periodDays) * 100) : 0;
              const isActive = ACTIVE_STATUSES.has(subscription.status);
              const canExpand = subscription.tracking_enabled;
              return (
                <article className="usage-subscription-row" key={subscription.id}>
                  <div className="usage-service-cell">
                    <span className="usage-service-mark" aria-hidden="true">{serviceInitials(subscription.service_name)}</span>
                    <div><strong>{subscription.service_name}</strong><span>{subscription.category_label} · {subscription.status.replaceAll("_", " ")}</span></div>
                  </div>
                  <div className="usage-frequency-cell">
                    <span className={`usage-status-pill status-${subscription.usage_status.toLowerCase().replaceAll(" ", "-")}`}>{subscription.usage_status}</span>
                    <div className="usage-progress-track" role="progressbar" aria-label={`${subscription.service_name} recorded active days`} aria-valuenow={Math.round(usagePercent)} aria-valuemin="0" aria-valuemax="100">
                      <span style={{ width: `${usagePercent}%` }} />
                    </div>
                    <small>{subscription.usage_frequency} · {periodLabel.toLowerCase()}</small>
                  </div>
                  <div className="usage-cost-cell">
                    <strong>{money(subscription.display_monthly_cost)}<small> / mo</small></strong>
                    <span>{money(subscription.display_yearly_cost)} / yr</span>
                    {subscription.display_cost_per_active_day != null && <small className="usage-cost-day">{money(subscription.display_cost_per_active_day)} per recorded active day</small>}
                  </div>
                  <div className="usage-meta-cell">
                    <span><b>Last activity</b>{subscription.last_activity_date || "—"}</span>
                    <span><b>Next renewal</b>{subscription.next_renewal_date ? `${subscription.next_renewal_date} · ${renewalLabel(subscription.next_renewal_date)}` : "Not detected"}</span>
                    <span><b>Usage source</b>{subscription.usage_data_source || "Unavailable"}</span>
                    <span className="usage-confidence">{subscription.usage_confidence}</span>
                  </div>
                  <div className="usage-actions">
                    {!subscription.tracking_enabled ? (
                      <button type="button" disabled={trackingBusy === subscription.id} onClick={() => startTracking(subscription)}>
                        {trackingBusy === subscription.id ? "Starting…" : "Start manual tracking"}
                      </button>
                    ) : (
                      <button type="button" onClick={() => { setActiveLogId(activeLogId === subscription.id ? null : subscription.id); setActivityDate(dateToday()); setActivityMessage(""); }}>
                        {activeLogId === subscription.id ? "Close" : "Log activity"}
                      </button>
                    )}
                    {!isActive && <small>Excluded from active spend totals</small>}
                  </div>
                  {canExpand && activeLogId === subscription.id && (
                    <form className="usage-log-form" onSubmit={(event) => saveActivity(event, subscription)}>
                      <label><span>Activity date</span><input type="date" max={dateToday()} required value={activityDate} onChange={(event) => setActivityDate(event.target.value)} /></label>
                      <button type="submit" disabled={trackingBusy === subscription.id}>{trackingBusy === subscription.id ? "Saving…" : "Save activity"}</button>
                    </form>
                  )}
                </article>
              );
            })}
          </div>
        )}
        {activityMessage && <p className="usage-live-message" role="status">{activityMessage}</p>}
      </section>

      <details className="usage-payment-details">
        <summary><span><FaCalendarAlt aria-hidden="true" /> Payment history analytics</span><small>Billing events only · never used as app activity</small></summary>
        <div className="usage-payment-toolbar">
          <label><span>Payment period</span><select value={paymentPeriod} onChange={(event) => setPaymentPeriod(event.target.value)}>{PERIODS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <strong>{money(paymentAnalytics.total)}<small> across {paymentAnalytics.count} payment records</small></strong>
        </div>
        <div className="usage-payment-comparison">
          <span>This month <strong>{money(paymentAnalytics.current)}</strong></span>
          <span>Last month <strong>{money(paymentAnalytics.previous)}</strong></span>
          <span>Change <strong>{paymentAnalytics.previous ? `${paymentAnalytics.current >= paymentAnalytics.previous ? "+" : "−"}${Math.abs((paymentAnalytics.current - paymentAnalytics.previous) / paymentAnalytics.previous * 100).toFixed(1)}%` : "—"}</strong></span>
        </div>
        <div className="usage-payment-comparison">
          <span>Expected this month <strong>{money(paymentAnalytics.current + paymentAnalytics.upcoming.reduce((sum, subscription) => sum + (subscription.display_charge || 0), 0))}</strong></span>
          <span>Upcoming renewals <strong>{paymentAnalytics.upcoming.length}</strong></span>
          {paymentAnalytics.highest && <span>Largest payment <strong>{paymentAnalytics.highest.payment.service_name} · {money(paymentAnalytics.highest.value)}</strong></span>}
          {paymentAnalytics.lowest && <span>Smallest payment <strong>{paymentAnalytics.lowest.payment.service_name} · {money(paymentAnalytics.lowest.value)}</strong></span>}
        </div>
        {paymentAnalytics.upcoming.length > 0 && <div className="usage-payment-vendor-list">{paymentAnalytics.upcoming.map((subscription) => <div className="usage-payment-vendor" key={subscription.id}><span>{subscription.service_name} · {renewalLabel(subscription.next_renewal_date)}</span><strong>{money(subscription.display_charge)}</strong></div>)}</div>}
        <div className="usage-payment-breakdown">
          <div><h3>Spending categories</h3>{paymentAnalytics.categories.map(([label, value]) => <div className="usage-payment-item" key={label}><span>{label}</span><strong>{money(value)}</strong><i><b style={{ width: `${paymentAnalytics.total ? (value / paymentAnalytics.total) * 100 : 0}%` }} /></i></div>)}{!paymentAnalytics.categories.length && <p>No payment records in this period.</p>}</div>
          <div><h3>Top services by payment</h3>{paymentAnalytics.vendors.map(([label, value], index) => <div className="usage-payment-vendor" key={label}><span>{index + 1}. {label}</span><strong>{money(value)}</strong></div>)}{!paymentAnalytics.vendors.length && <p>No payment records in this period.</p>}</div>
        </div>
        <p>Payment records describe charges and do not establish whether an app or service was used.</p>
      </details>

      <AddSubscriptionModal isOpen={showAddModal} onClose={() => setShowAddModal(false)} onAdded={async () => { await refreshDashboard(); await loadUsage(); }} />
    </section>
  );
}
