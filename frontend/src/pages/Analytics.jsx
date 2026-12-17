import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useOutletContext } from "react-router-dom";
import { FaCalendarAlt, FaChartLine, FaCoins, FaDownload, FaLayerGroup, FaPiggyBank, FaRedo, FaSyncAlt, FaTags, FaWallet } from "react-icons/fa";
import { FiChevronDown, FiLogOut, FiSettings, FiZap } from "react-icons/fi";
import { Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import NotificationBell from "../components/dashboard/NotificationBell";
import PageHeader from "../components/dashboard/PageHeader";
import CurrencySelector from "../components/dashboard/CurrencySelector";
import { startGmailConnection, syncGmailSubscriptions } from "../services/gmailApi";
import { connectUsageTracker, deleteManualUsage, disconnectUsageTracker, getUsageAnalytics, getUsageTrackerStatus, saveManualUsage } from "../services/usageApi";
import { logoutUser } from "../services/apiClient";
import { normalizeCurrency } from "../utils/currency";
import { useCurrency } from "../context/CurrencyContext";
import { daysUntilCalendarDate } from "../utils/dateFormat";
import "../styles/usageAnalytics.css";

const PERIODS = [
  ["30", "Last 30 days"],
  ["3", "Last 3 months"],
  ["6", "Last 6 months"],
  ["12", "Last 12 months"],
  ["all", "All time"],
];
const CHART_COLORS = ["#7c3aed", "#9b70e5", "#b99aee", "#d1bdf3", "#e3d6f7", "#8b5cf6"];
const USAGE_STATUSES = ["Frequently Used", "Moderately Used", "Rarely Used", "No Usage Detected in the Last 24 Hours", "Collecting Usage Data", "Potentially Unused", "Manually Reported", "Unknown"];
const ACTIVE_STATUSES = new Set(["active"]);
const LOW_USAGE_STATUSES = new Set(["Rarely Used", "Potentially Unused"]);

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

function AnalyticsSectionSummary({ Icon, title, description, trailing = null }) {
  return (
    <summary className="analytics-collapsible-summary">
      <span className="analytics-collapsible-icon" aria-hidden="true"><Icon /></span>
      <span className="analytics-collapsible-copy"><strong>{title}</strong><small>{description}</small></span>
      {trailing && <span className="analytics-collapsible-trailing" onClick={(event) => event.stopPropagation()}>{trailing}</span>}
      <FiChevronDown className="analytics-collapsible-chevron" aria-hidden="true" />
    </summary>
  );
}

function convertAmount(value, fromCurrency, targetCurrency, convert) {
  if (value == null || !Number.isFinite(Number(value))) return null;
  if (normalizeCurrency(fromCurrency) === normalizeCurrency(targetCurrency)) return Number(value);
  if (!convert) return null;
  const converted = convert(Number(value), fromCurrency);
  return converted == null || !Number.isFinite(Number(converted)) ? null : Number(converted);
}

function isCompletedPayment(payment) {
  const status = String(payment.payment_status || payment.status || "completed").toLowerCase();
  const category = String(payment.category || "").toLowerCase();
  return ["completed", "successful", "succeeded", "settled", "paid"].includes(status) &&
    !category.includes("refund") && category !== "credit";
}

export default function Analytics() {
  const { dashboard = {}, refreshDashboard, selectedCurrency, onSelectCurrency, onToggleSidebar } = useOutletContext();
  const { baseCurrency, format, convert } = useCurrency();
  const navigate = useNavigate();
  const [period, setPeriod] = useState("30");
  const [chartGrain, setChartGrain] = useState("monthly");
  const [usageData, setUsageData] = useState({ subscriptions: [] });
  const requestSequence = useRef(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [trackerStatus, setTrackerStatus] = useState({ status: "not_connected", service_count: 0, coverage_days: 0 });
  const [trackerBusy, setTrackerBusy] = useState(false);
  const [trackerConsent, setTrackerConsent] = useState(false);
  const [trackerToken, setTrackerToken] = useState("");
  const [trackerMessage, setTrackerMessage] = useState("");
  const [manualTarget, setManualTarget] = useState(null);
  const [manualDays, setManualDays] = useState("0");
  const [manualLastUsed, setManualLastUsed] = useState("");
  const [manualBusy, setManualBusy] = useState(false);
  const [manualError, setManualError] = useState("");
  const [usageGuideOpen, setUsageGuideOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const profileDropdownRef = useRef(null);
  const currency = normalizeCurrency(baseCurrency || selectedCurrency || dashboard.fx_metadata?.base_currency || "INR");
  const money = (value) => value == null ? "Unavailable" : format(value, currency);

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

  const loadTrackerStatus = useCallback(async () => {
    try { setTrackerStatus(await getUsageTrackerStatus()); }
    catch { setTrackerStatus({ status: "error", service_count: 0, coverage_days: 0 }); }
  }, []);

  useEffect(() => {
    // Fetch results update state asynchronously; the initial state is declared above.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadUsage();
  }, [loadUsage]);

  useEffect(() => {
    // Load tracker state from the authenticated API on mount.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    loadTrackerStatus();
  }, [loadTrackerStatus]);

  useEffect(() => {
    const refreshVisibleAnalytics = () => {
      if (document.visibilityState !== "visible") return;
      void Promise.all([loadUsage(), loadTrackerStatus()]);
    };
    const intervalId = window.setInterval(refreshVisibleAnalytics, 60_000);
    document.addEventListener("visibilitychange", refreshVisibleAnalytics);
    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", refreshVisibleAnalytics);
    };
  }, [loadUsage, loadTrackerStatus]);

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

  const analytics = (() => {
    const active = subscriptions.filter((s) => ACTIVE_STATUSES.has(s.status));
    const activeWithCost = active.filter((s) => s.display_monthly_cost != null);
    const monthly = activeWithCost.reduce((sum, s) => sum + s.display_monthly_cost, 0);
    const counts = Object.fromEntries(USAGE_STATUSES.map((status) => [status, subscriptions.filter((s) =>
      s.usage_status === status
    ).length]));
    const lowUsage = active.filter((s) => LOW_USAGE_STATUSES.has(s.usage_status) && s.display_monthly_cost != null);
    const unusedSubscriptions = active.filter((s) => s.usage_status === "Potentially Unused" && s.display_monthly_cost != null);
    const potentialSavingsMonthly = unusedSubscriptions.reduce((sum, s) => sum + s.display_monthly_cost, 0);
    const measured = active.filter((s) => s.tracking_enabled && s.active_minutes_30 > 0);
    const mostUsed = [...measured].sort((a, b) => b.active_minutes_30 - a.active_minutes_30)[0] || null;
    const upcomingLowUsage = lowUsage.find((s) => {
      const days = daysUntilCalendarDate(s.next_renewal_date);
      return days !== null && days >= 0 && days <= 30;
    }) || null;
    const upcoming = active.filter((s) => {
      const days = daysUntilCalendarDate(s.next_renewal_date);
      return days !== null && days >= 0 && days <= 30;
    });
    const nextRenewal = [...upcoming].sort((a, b) => String(a.next_renewal_date).localeCompare(String(b.next_renewal_date)))[0] || null;
    return { active, monthly, annual: monthly * 12, counts, lowUsage, potentialSavingsMonthly, measured, mostUsed, upcomingLowUsage, upcoming, nextRenewal };
  })();
  const detectedUsage = subscriptions.filter((subscription) => subscription.tracking_enabled);
  const totalUsageDays = detectedUsage.reduce((sum, subscription) => sum + Number(subscription.active_days_30 || 0), 0);
  const totalActiveMinutes = detectedUsage.reduce((sum, subscription) => sum + Number(subscription.active_minutes_30 || 0), 0);
  const lastUsedDate = detectedUsage.map((subscription) => subscription.last_activity_at || subscription.last_activity_date).filter(Boolean).sort().at(-1) || null;

  const paymentAnalytics = (() => {
    const now = new Date();
    const days = period === "3" ? 90 : period === "6" ? 183 : period === "12" ? 365 : Number(period);
    const start = period === "all" ? null : new Date(now.getTime() - (days - 1) * 86400000);
    const subscriptionById = new Map();
    subscriptions.forEach((subscription) => {
      subscriptionById.set(Number(subscription.id), subscription);
      (subscription.duplicate_ids || []).forEach((id) => subscriptionById.set(Number(id), subscription));
    });
    const eligiblePayments = (dashboard.payment_history || []).filter((payment) => {
      const date = new Date(payment.payment_date || payment.created_at);
      return !Number.isNaN(date.getTime()) && date <= now && isCompletedPayment(payment);
    });
    const payments = eligiblePayments.filter((payment) => {
      const date = new Date(payment.payment_date || payment.created_at);
      return !start || date >= start;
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
      const linkedSubscription = subscriptionById.get(Number(payment.subscription_id));
      const category = categoryLabel(payment.spending_category || linkedSubscription?.category_label || metadata?.merchant_category || metadata?.bank_category || payment.category);
      const merchant = payment.service_name || linkedSubscription?.service_name || "Unknown service";
      categories.set(category, (categories.get(category) || 0) + value);
      vendors.set(merchant, (vendors.get(merchant) || 0) + value);
    }
    return {
      total,
      count: datedPayments.length,
      categories: [...categories.entries()].sort((a, b) => b[1] - a[1]),
      vendors: [...vendors.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5),
      highest: [...datedPayments].sort((a, b) => b.value - a.value)[0] || null,
      lowest: [...datedPayments].sort((a, b) => a.value - b.value)[0] || null,
      upcoming: analytics.upcoming.map((subscription) => ({
        ...subscription,
        display_charge: convertAmount(subscription.amount, subscription.currency, currency, convert),
      })),
      current: eligiblePayments.filter((payment) => {
        const date = new Date(payment.payment_date || payment.created_at);
        return !Number.isNaN(date.getTime()) && date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth();
      }).reduce((sum, payment) => sum + (convertAmount(payment.amount, payment.currency, currency, convert) || 0), 0),
      previous: eligiblePayments.filter((payment) => {
        const date = new Date(payment.payment_date || payment.created_at);
        const previousMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        return isCompletedPayment(payment) && !Number.isNaN(date.getTime()) && date.getFullYear() === previousMonth.getFullYear() && date.getMonth() === previousMonth.getMonth();
      }).reduce((sum, payment) => sum + (convertAmount(payment.amount, payment.currency, currency, convert) || 0), 0),
      datedPayments,
    };
  })();

  const spendingTrend = (() => {
    const buckets = new Map();
    paymentAnalytics.datedPayments.forEach(({ payment, value }) => {
      const date = new Date(payment.payment_date || payment.created_at);
      const key = chartGrain === "yearly"
        ? String(date.getFullYear())
        : `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
      const label = chartGrain === "yearly"
        ? key
        : date.toLocaleDateString(undefined, { month: "short", year: "2-digit" });
      const current = buckets.get(key) || { key, label, amount: 0 };
      current.amount += value;
      buckets.set(key, current);
    });
    return [...buckets.values()].sort((a, b) => a.key.localeCompare(b.key));
  })();

  const categoryBreakdown = (() => {
    const totals = new Map();
    analytics.active.forEach((subscription) => {
      if (subscription.display_monthly_cost == null) return;
      totals.set(subscription.category_label, (totals.get(subscription.category_label) || 0) + subscription.display_monthly_cost);
    });
    return [...totals.entries()].map(([name, amount]) => ({ name, amount }))
      .sort((a, b) => b.amount - a.amount);
  })();
  const paymentCategoryBreakdown = paymentAnalytics.categories.filter(([name]) =>
    selectedCategory === "all" || selectedCategory === name
  );

  const insights = (() => {
    const items = [];
    if (analytics.upcoming.length) {
      const next = [...analytics.upcoming].sort((a, b) => String(a.next_renewal_date).localeCompare(String(b.next_renewal_date)))[0];
      items.push({ title: "Renewal approaching", text: `${next.service_name} is scheduled to renew ${renewalLabel(next.next_renewal_date).toLowerCase()}.`, kind: "renewal" });
    }
    if (analytics.lowUsage.length) items.push({ title: "Low recorded usage", text: `${analytics.lowUsage.length} active subscription(s) have low recorded use from automatic tracking or manually confirmed data. Review before deciding what to do.`, kind: "usage" });
    if (paymentAnalytics.current > paymentAnalytics.previous && paymentAnalytics.previous > 0) {
      items.push({ title: "Spending increased", text: `Completed payments this month are higher than last month (${money(paymentAnalytics.current)} vs ${money(paymentAnalytics.previous)}).`, kind: "spending" });
    }
    if (!items.length && analytics.active.length) items.push({ title: "Spending baseline", text: `Your known active subscription run rate is ${money(analytics.monthly)} per month.`, kind: "baseline" });
    return items;
  })();

  function exportAnalyticsReport() {
    const doc = new jsPDF();
    const pageWidth = doc.internal.pageSize.getWidth();
    doc.setFontSize(20);
    doc.setTextColor(80, 45, 130);
    doc.text("SubSense AI Analytics Report", 14, 20);
    doc.setFontSize(10);
    doc.setTextColor(90, 82, 105);
    doc.text(`Period: ${periodLabel}  |  Currency: ${currency}`, 14, 28);
    doc.text(`Generated: ${new Date().toLocaleDateString()}`, pageWidth - 14, 28, { align: "right" });
    autoTable(doc, {
      startY: 35,
      head: [["Summary", "Value"]],
      body: [
        ["Active subscriptions", String(analytics.active.length)],
        ["Monthly recurring spend", money(analytics.monthly)],
        ["Estimated annual spend", money(analytics.annual)],
        ["Potential monthly savings from confirmed non-use", money(analytics.potentialSavingsMonthly)],
        ["Completed payments in selected period", `${money(paymentAnalytics.total)} (${paymentAnalytics.count} records)`],
      ],
      headStyles: { fillColor: [124, 58, 237] },
    });
    autoTable(doc, {
      startY: doc.lastAutoTable.finalY + 8,
      head: [["Category", "Monthly subscription cost", "Share"]],
      body: categoryBreakdown.length
        ? categoryBreakdown.map((entry) => [entry.name, money(entry.amount), analytics.monthly ? `${(entry.amount / analytics.monthly * 100).toFixed(1)}%` : "0%"])
        : [["No category data", "â€”", "â€”"]],
      headStyles: { fillColor: [124, 58, 237] },
    });
    autoTable(doc, {
      startY: doc.lastAutoTable.finalY + 8,
      head: [["Usage status", "Subscriptions"]],
      body: USAGE_STATUSES.map((status) => [status, String(analytics.counts[status] || 0)]),
      headStyles: { fillColor: [124, 58, 237] },
    });
    autoTable(doc, {
      startY: doc.lastAutoTable.finalY + 8,
      head: [["Subscription", "Category", "Status", "Monthly", "Annual", "Usage", "Next renewal"]],
      body: subscriptions.length
        ? subscriptions.map((subscription) => [subscription.service_name, subscription.category_label, subscription.status, money(subscription.display_monthly_cost), money(subscription.display_yearly_cost), subscription.usage_status, subscription.next_renewal_date || "Not detected"])
        : [["No subscriptions", "—", "—", "—", "—", "—", "—"]],
      styles: { fontSize: 8 },
      headStyles: { fillColor: [124, 58, 237] },
    });
    autoTable(doc, {
      startY: doc.lastAutoTable.finalY + 8,
      head: [["Payment category", "Completed payment amount", "Share of period total"]],
      body: paymentAnalytics.categories.length
        ? paymentAnalytics.categories.map(([name, amount]) => [name, money(amount), paymentAnalytics.total ? `${(amount / paymentAnalytics.total * 100).toFixed(1)}%` : "0%"])
        : [["No category payment data", "—", "—"]],
      headStyles: { fillColor: [124, 58, 237] },
    });
    autoTable(doc, {
      startY: doc.lastAutoTable.finalY + 8,
      head: [["Payment service", "Completed payment amount"]],
      body: paymentAnalytics.vendors.length
        ? paymentAnalytics.vendors.map(([name, amount]) => [name, money(amount)])
        : [["No service payment data", "—"]],
      headStyles: { fillColor: [124, 58, 237] },
    });
    autoTable(doc, {
      startY: doc.lastAutoTable.finalY + 8,
      head: [["Insight", "Observation"]],
      body: insights.length ? insights.slice(0, 3).map(({ title, text }) => [title, text]) : [["No insights", "Not enough current data to generate observations."]],
      headStyles: { fillColor: [124, 58, 237] },
    });
    doc.save("subsense-analytics-report.pdf");
  }

  async function connectGmail() {
    try {
      const { authorizationUrl } = await startGmailConnection();
      window.location.assign(authorizationUrl);
    } catch (error) {
      window.alert(error.message || "Unable to start Gmail connection.");
    }
  }

  function revealAnalyticsSection(id) {
    const target = document.getElementById(id);
    if (!target) return;
    let ancestor = target;
    while (ancestor) {
      if (ancestor instanceof HTMLDetailsElement) ancestor.open = true;
      ancestor = ancestor.parentElement;
    }
    target.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  async function refreshData() {
    if (syncing) return;
    setSyncing(true);
    try {
      if (dashboard.gmail_connected) await syncGmailSubscriptions(dashboard.active_account || null);
      await refreshDashboard();
      await Promise.all([loadUsage(), loadTrackerStatus()]);
    } catch (error) {
      setLoadError(error.message || "Unable to refresh subscription data.");
    } finally {
      setSyncing(false);
    }
  }

  async function connectTracker() {
    setTrackerBusy(true);
    setTrackerStatus((current) => ({ ...current, status: "pending" }));
    setTrackerMessage("");
    try {
      const result = await connectUsageTracker();
      setTrackerToken(result.token || "");
      setTrackerMessage(`Connection prepared for ${result.services?.length || 0} supported subscription${result.services?.length === 1 ? "" : "s"}. Copy the scoped connection token into the extension popup.`);
      await Promise.all([loadUsage(), loadTrackerStatus()]);
    } catch (error) {
      setTrackerStatus({ status: "error", service_count: 0, coverage_days: 0 });
      setTrackerMessage(error.message || "Unable to prepare the usage tracker.");
    } finally {
      setTrackerBusy(false);
    }
  }

  async function updateTracker(action) {
    setTrackerBusy(true);
    try {
      if (action === "disconnect") { await disconnectUsageTracker(); setTrackerToken(""); }
      await Promise.all([loadUsage(), loadTrackerStatus()]);
    } catch (error) {
      setTrackerMessage(error.message || "Unable to update tracker status.");
    } finally {
      setTrackerBusy(false);
    }
  }

  function openManualUsage(subscription) {
    setManualTarget(subscription);
    setManualDays(subscription.manual_usage ? String(subscription.active_days || 0) : "0");
    setManualLastUsed(subscription.last_activity_date || "");
    setManualError("");
  }

  async function submitManualUsage(event) {
    event.preventDefault();
    if (!manualTarget) return;
    const days = Number(manualDays);
    if (!Number.isInteger(days) || days < 0 || days > 30) {
      setManualError("Enter a whole number from 0 to 30.");
      return;
    }
    if (days > 0 && !manualLastUsed) {
      setManualError("Choose the most recent date you used this subscription.");
      return;
    }
    setManualBusy(true);
    setManualError("");
    try {
      await saveManualUsage(manualTarget.id, { usage_days: days, last_used_date: manualLastUsed || null }, manualTarget.manual_usage);
      setManualTarget(null);
      await loadUsage();
    } catch (error) {
      setManualError(error.message || "Unable to save usage data.");
    } finally {
      setManualBusy(false);
    }
  }

  async function clearManualUsage(subscription) {
    setManualBusy(true);
    try {
      await deleteManualUsage(subscription.id);
      await loadUsage();
    } catch (error) {
      setLoadError(error.message || "Unable to remove manual usage data.");
    } finally {
      setManualBusy(false);
    }
  }

  const isConnected = Boolean(dashboard.gmail_connected);
  const user = dashboard.user || {};
  const userName = user.name || user.email?.split("@")[0] || "User";
  const periodLabel = PERIODS.find(([key]) => key === period)?.[1] || "Selected period";

  useEffect(() => {
    function closeProfileMenu(event) {
      if (profileDropdownRef.current && !profileDropdownRef.current.contains(event.target)) setProfileMenuOpen(false);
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

  return (
    <section className="dashboard-section analytics-dashboard usage-analytics">
      <PageHeader title="Analytics" subtitle="Track spending, usage, and discover savings opportunities." Icon={FaChartLine} onToggleSidebar={onToggleSidebar} className="analytics-page-header" controlsClassName="analytics-header-controls">
            <CurrencySelector currentCurrency={currency} onCurrencyChange={onSelectCurrency} />
            <div className="analytics-mobile-notifications"><NotificationBell /></div>
            <div className="header-profile-dropdown-wrap" ref={profileDropdownRef}>
              <button type="button" className="header-user-pill" onClick={() => setProfileMenuOpen((open) => !open)} aria-expanded={profileMenuOpen} aria-haspopup="menu" title={user.email || userName}>
                <span className="header-user-avatar" aria-hidden="true">{user.picture || user.profile_picture ? <img src={user.picture || user.profile_picture} alt="" referrerPolicy="no-referrer" /> : userName.charAt(0).toUpperCase()}</span>
                <span className="header-user-name">{userName}</span><FiChevronDown className="header-user-caret" aria-hidden="true" />
              </button>
              {profileMenuOpen && <div className="header-user-menu" role="menu">
                <div className="header-user-menu-info"><strong>{userName}</strong>{user.email && <span>{user.email}</span>}</div>
                <button type="button" role="menuitem" className="header-user-menu-item" onClick={() => { setProfileMenuOpen(false); navigate("/settings"); }}><FiSettings aria-hidden="true" /><span>Account &amp; Theme Settings</span></button>
                <button type="button" role="menuitem" className="header-user-menu-item is-danger" onClick={() => { setProfileMenuOpen(false); logoutUser(); }}><FiLogOut aria-hidden="true" /><span>Logout</span></button>
              </div>}
            </div>
      </PageHeader>

      <section className="analytics-hero" aria-labelledby="analytics-hero-title">
        <div className="analytics-hero-copy">
          <span className="analytics-hero-kicker">SUBSCRIPTION ANALYTICS</span>
          <h2 id="analytics-hero-title">Your Spending &amp; Insights</h2>
          <p>Understand your subscription spending, trends, and savings opportunities.</p>
        </div>
        <div className="analytics-hero-visual" aria-hidden="true">
          <span className="analytics-hero-orbit" />
          <div className="analytics-hero-chart"><i /><i /><i /><i /><i /><b><FaChartLine /></b></div>
          <div className="analytics-hero-donut"><span /></div>
        </div>
        <div className="analytics-hero-actions">
          <button type="button" className="analytics-hero-export" onClick={exportAnalyticsReport}><FaDownload aria-hidden="true" /><span>Export Report</span></button>
          <button type="button" className="analytics-hero-refresh" onClick={refreshData} disabled={syncing}><FaSyncAlt className={syncing ? "usage-spin" : ""} aria-hidden="true" /><span>{syncing ? "Refreshing..." : "Refresh"}</span></button>
        </div>
      </section>



      {!isConnected && (
        <div className="usage-source-note">
          <span>Payment history can still sync through other sources. Gmail receipts are billing evidence only; they do not reveal app activity.</span>
          <button type="button" onClick={connectGmail}>Connect Gmail for payment detection</button>
        </div>
      )}

      {loadError && <div className="usage-error" role="alert">{loadError}</div>}

      <div className="usage-summary-grid analytics-summary-grid" aria-label="Subscription spending summary">
        <article>
          <div className="analytics-kpi-heading"><span>Active subscriptions</span><i className="analytics-kpi-icon" aria-hidden="true"><FaLayerGroup /></i></div>
          <strong>{analytics.active.length}</strong>
          <small>Currently active subscription plans</small>
        </article>
        <article>
          <div className="analytics-kpi-heading"><span>Monthly spend</span><i className="analytics-kpi-icon" aria-hidden="true"><FaWallet /></i></div>
          <strong>{money(analytics.monthly)}</strong>
          <small>Normalized from active billing cycles</small>
        </article>
        <article>
          <div className="analytics-kpi-heading"><span>Estimated annual spend</span><i className="analytics-kpi-icon" aria-hidden="true"><FaCalendarAlt /></i></div>
          <strong>{money(analytics.annual)}</strong>
          <small>Current monthly run rate multiplied by 12</small>
        </article>
        <article className="usage-savings-summary">
          <div className="analytics-kpi-heading"><span>Potential savings</span><i className="analytics-kpi-icon" aria-hidden="true"><FaPiggyBank /></i></div>
          <strong>{money(analytics.potentialSavingsMonthly)}<small> / mo</small></strong>
          <small>Only plans with 30 observed days and zero recorded usage; estimate, not guaranteed savings</small>
        </article>
      </div>

      <>
        <div className="analytics-chart-grid">
          <section className="analytics-panel" aria-labelledby="overview-trend-title">
            <div className="analytics-panel-heading"><div><h2 id="overview-trend-title">Completed spending trend</h2><p>{periodLabel} Â· completed payment records only</p></div><div className="analytics-trend-controls"><div className="analytics-segmented-controls"><button type="button" className={chartGrain === "monthly" ? "is-active" : ""} onClick={() => setChartGrain("monthly")}>Monthly</button><button type="button" className={chartGrain === "yearly" ? "is-active" : ""} onClick={() => setChartGrain("yearly")}>Yearly</button></div></div></div>
            <SpendingChart data={spendingTrend} money={money} timeLabel={chartGrain === "yearly" ? "Year" : "Month"} />
            <p className="analytics-data-note">Pending, failed and refunded transactions are excluded. The chart only represents payment records available to this account.</p>
          </section>
          <section className="analytics-panel" aria-labelledby="overview-category-title">
            <div className="analytics-panel-heading"><div><h2 id="overview-category-title">Monthly cost by category</h2><p>Active subscriptions with a recognized billing cycle</p></div><button type="button" onClick={() => revealAnalyticsSection("analytics-payment-categories")}>View categories</button></div>
            <CategoryChart data={categoryBreakdown} money={money} onSelect={(name) => { setSelectedCategory(name); revealAnalyticsSection("analytics-payment-categories"); }} />
          </section>
        </div>
        <details className="analytics-collapsible-panel analytics-insights-panel" open>
          <AnalyticsSectionSummary Icon={FiZap} title="AI Insights" description="Rule-based observations from billing and automatic usage data." trailing={<Link to="/insights">View all insights</Link>} />
          <div className="analytics-collapsible-content"><InsightList items={insights.slice(0, 3)} emptyText="There is not enough recorded information to generate insights yet." /></div>
        </details>

      </>

      <div className="analytics-detail-grid">
        <details className="analytics-collapsible-panel analytics-panel usage-analysis-section">
          <AnalyticsSectionSummary Icon={FaLayerGroup} title="Subscription-wise Analysis" description="Costs come from billing records. Usage is detected on supported service websites." trailing={<span>{subscriptions.length} subscriptions</span>} />
          <div className="analytics-collapsible-content">
          {loading ? <p className="usage-empty">Loading subscription analytics...</p> : !subscriptions.length ? (
            <div className="usage-empty"><strong>No subscriptions found yet.</strong><span>Add a subscription or sync your authorized payment sources.</span></div>
          ) : (
            <div className="usage-subscription-list">
              {subscriptions.map((subscription) => {
                const days = Number(subscription.active_days) || 0;
                const periodDays = subscription.usage_period_days || 30;
                const usagePercent = subscription.tracking_enabled ? Math.min(100, (days / periodDays) * 100) : 0;
                const isActive = ACTIVE_STATUSES.has(subscription.status);
                return (
                  <article className="usage-subscription-row" key={subscription.id}>
                    <div className="usage-service-cell"><span className="usage-service-mark" aria-hidden="true">{serviceInitials(subscription.service_name)}</span><div><strong>{subscription.service_name}</strong><span>{subscription.category_label} · {subscription.status.replaceAll("_", " ")}</span></div></div>
                    <div className="usage-frequency-cell"><span className={`usage-status-pill status-${subscription.usage_status.toLowerCase().replaceAll(" ", "-")}`}>{subscription.usage_status}</span><div className="usage-progress-track" role="progressbar" aria-label={`${subscription.service_name} detected active days`} aria-valuenow={Math.round(usagePercent)} aria-valuemin="0" aria-valuemax="100"><span style={{ width: `${usagePercent}%` }} /></div><small>{subscription.usage_frequency} · {periodLabel.toLowerCase()}</small></div>
                    <div className="usage-cost-cell"><strong>{money(subscription.display_monthly_cost)}<small> / mo</small></strong><span>{money(subscription.display_yearly_cost)} / yr</span><small>{subscription.active_minutes || 0} active minutes</small></div>
                    <div className="usage-meta-cell"><span><b>Next renewal</b>{subscription.next_renewal_date ? `${subscription.next_renewal_date} · ${renewalLabel(subscription.next_renewal_date)}` : "Not detected"}</span><span><b>Category / status</b>{subscription.category_label} · {subscription.status.replaceAll("_", " ")}</span></div>
                    {!isActive && <small className="usage-inactive-note">Excluded from active spend totals</small>}
                  </article>
                );
              })}
            </div>
          )}
          </div>
        </details>

        <details className="analytics-collapsible-panel analytics-panel usage-payment-history">
          <AnalyticsSectionSummary Icon={FaWallet} title="Payment History Analytics" description="Billing events only; never treated as app activity." />
          <div className="analytics-collapsible-content">
          <div className="usage-payment-toolbar">
            <label><span>Selected period</span><select value={period} onChange={(event) => { setLoading(true); setPeriod(event.target.value); }}>{PERIODS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            <strong>{money(paymentAnalytics.total)}<small> across {paymentAnalytics.count} payment {paymentAnalytics.count === 1 ? "record" : "records"}</small></strong>
          </div>
          <div className="usage-payment-comparison is-month-comparison">
            <span><span className="usage-payment-metric-label">This month</span><strong>{money(paymentAnalytics.current)}</strong></span>
            <span><span className="usage-payment-metric-label">Last month</span><strong>{money(paymentAnalytics.previous)}</strong></span>
            <span className={paymentAnalytics.current > paymentAnalytics.previous ? "is-negative" : "is-positive"}><span className="usage-payment-metric-label">Change</span><strong>{paymentAnalytics.previous ? `${paymentAnalytics.current >= paymentAnalytics.previous ? "+" : "−"}${Math.abs((paymentAnalytics.current - paymentAnalytics.previous) / paymentAnalytics.previous * 100).toFixed(1)}%` : paymentAnalytics.current ? "New" : "—"}</strong></span>
          </div>
          <div className="usage-payment-comparison is-period-comparison">
            <span><span className="usage-payment-metric-label">Expected this month</span><strong>{money(paymentAnalytics.current + paymentAnalytics.upcoming.reduce((sum, subscription) => sum + (subscription.display_charge || 0), 0))}</strong></span>
            <span><span className="usage-payment-metric-label">Upcoming renewals</span><strong>{paymentAnalytics.upcoming.length}</strong></span>
            {paymentAnalytics.highest && <span><span className="usage-payment-metric-label">Largest payment · {paymentAnalytics.highest.payment.service_name}</span><strong>{money(paymentAnalytics.highest.value)}</strong></span>}
            {paymentAnalytics.lowest && <span><span className="usage-payment-metric-label">Smallest payment · {paymentAnalytics.lowest.payment.service_name}</span><strong>{money(paymentAnalytics.lowest.value)}</strong></span>}
          </div>
          {paymentAnalytics.upcoming.length > 0 && <div className="usage-payment-vendor-list">{paymentAnalytics.upcoming.map((subscription) => <div className="usage-payment-vendor" key={subscription.id}><span>{subscription.service_name} · {renewalLabel(subscription.next_renewal_date)}</span><strong>{money(subscription.display_charge)}</strong></div>)}</div>}
          <p className="analytics-data-note">Payment records describe charges and do not establish whether a service was used.</p>
          </div>
        </details>
      </div>

      <details id="analytics-payment-categories" className="analytics-collapsible-panel analytics-panel">
          <AnalyticsSectionSummary Icon={FaTags} title={selectedCategory === "all" ? "Spending Categories" : `Spending Categories · ${selectedCategory}`} description="Based on completed subscription payment records." trailing={selectedCategory !== "all" && <button type="button" className="analytics-text-button" onClick={() => setSelectedCategory("all")}>Clear category</button>} />
          <div className="analytics-collapsible-content">
          {paymentCategoryBreakdown.length ? paymentCategoryBreakdown.map(([name, amount]) => {
            const share = paymentAnalytics.total ? amount / paymentAnalytics.total * 100 : 0;
            return <div className="usage-payment-item" key={name}><span>{name}</span><strong>{money(amount)} · {share.toFixed(1)}%</strong><i><b style={{ width: `${Math.min(100, share)}%` }} /></i></div>;
          }) : <p className="analytics-empty">No completed payment category matches this selection and period.</p>}
          </div>
      </details>

      <details className="usage-waste-analysis">
        <summary className="usage-waste-summary">
          <span className="usage-waste-icon" aria-hidden="true"><FaChartLine /></span>
          <span className="usage-waste-title"><strong>Subscription Usage &amp; Waste Analysis</strong><small>Rolling 30-day minutes: Frequently ≥300, Moderately 60–299, Rarely 1–59. “Possibly Unused” requires 30 observed days with zero usage.</small></span>
          <span className={`usage-tracker-status is-${trackerStatus.status || "error"}`}>{({ not_connected: "Tracking Not Connected", pending: "Connection Pending", active: "Tracking Active", insufficient_data: "Collecting Usage Data", paused: "Tracking Paused", error: "Tracking Error" })[trackerStatus.status] || "Tracking Not Connected"}</span>
          <FiChevronDown className="usage-waste-chevron" aria-hidden="true" />
        </summary>
        <div className="usage-waste-content">
          <div className="usage-tracker-card">
            {(trackerStatus.status === "not_connected" || trackerStatus.status === "error") ? (
              <div className="usage-tracker-empty">
                <div><strong>{trackerStatus.status === "error" ? "Automatic tracking is unavailable" : "Usage tracking is not enabled"}</strong><p>Connect the supported SubSense browser extension or manually update usage for subscriptions you can confirm.</p></div>
                <div className="usage-tracker-actions"><button type="button" onClick={() => setUsageGuideOpen(true)}>How to Enable Tracking</button><button type="button" className="is-secondary" onClick={() => openManualUsage(subscriptions.find((item) => !item.manual_usage) || subscriptions[0])} disabled={!subscriptions.length}>Set Usage Manually</button></div>
              </div>
            ) : (
              <div className="usage-tracker-summary"><p>{trackerStatus.status === "paused" ? "Automatic tracking is paused. Resume it in the browser extension, or update usage manually." : trackerStatus.status === "insufficient_data" ? `Collecting usage data across ${trackerStatus.coverage_days || 0} observed days. Minute-based usage classifications appear as activity is detected; Possibly Unused requires 30 observed days with zero usage.` : `Automatic tracking is enabled for ${trackerStatus.service_count || 0} supported services.`}</p><div className="usage-tracker-actions"><button type="button" className="is-secondary" disabled={trackerBusy} onClick={() => updateTracker("disconnect")}>Disconnect tracker</button><button type="button" className="is-secondary" onClick={() => setUsageGuideOpen(true)}>How to Enable Tracking</button></div></div>
            )}
          </div>

          <div className="usage-analysis-table-wrap">
            <div className="usage-analysis-table" role="table" aria-label="Subscription usage in the last 30 days">
              <div className="usage-analysis-table-head" role="row"><span role="columnheader">Service</span><span role="columnheader">Usage (Last 30 Days)</span><span role="columnheader">Status</span><span role="columnheader">Monthly Cost</span><span role="columnheader">Insight</span></div>
              {loading ? <p className="usage-empty">Loading usage data...</p> : subscriptions.length ? subscriptions.map((subscription) => {
                const days = Math.max(0, Math.min(30, Number(subscription.active_days_30) || 0));
                const minutes = Math.max(0, Number(subscription.active_minutes_30) || 0);
                const coverageDays = Number(subscription.tracking_coverage_days) || 0;
                const status = !subscription.tracking_enabled ? "Tracking Not Connected" : subscription.usage_status;
                const percent = Math.min(100, Math.round((minutes / 300) * 100));
                const insight = status === "Potentially Unused" ? `No active usage across 30 observed days. Review whether to cancel and save ${money(subscription.display_monthly_cost)} per month.` : status === "No Usage Detected in the Last 24 Hours" ? "Continue tracking to get reliable waste insights." : status === "Collecting Usage Data" ? "Collecting usage data. Usage classifications appear as activity is detected." : status === "Tracking Not Connected" ? "Connect the SubSense AI extension to detect real active usage." : status === "Manually Reported" ? "This usage was entered manually and is not included in automatic zero-usage classification." : minutes >= 300 ? "You are using this subscription frequently." : minutes >= 60 ? "You are using this subscription moderately." : minutes > 0 ? "Some active usage was detected. Continue tracking for more context." : "Usage data is being collected.";
                return <article className="usage-analysis-table-row" role="row" key={subscription.id}>
                  <div className="usage-table-cell usage-table-service" role="cell" data-label="Service"><span className="usage-service-mark" aria-hidden="true">{serviceInitials(subscription.service_name)}</span><span><strong>{subscription.service_name}</strong><small>{subscription.category_label}</small></span></div>
                  <div className="usage-table-cell usage-table-days" role="cell" data-label="Usage (Last 30 Days)"><strong>{subscription.tracking_enabled && !subscription.manual_usage ? `${minutes} min (${percent}% of 300 min)` : subscription.manual_usage ? "Manual report" : "Unavailable"}</strong><span className="usage-progress-track" role="progressbar" aria-label={`${subscription.service_name} minutes relative to 300 minute frequent-use threshold`} aria-valuenow={subscription.tracking_enabled && !subscription.manual_usage ? percent : 0} aria-valuemin="0" aria-valuemax="100"><span style={{ width: `${subscription.tracking_enabled && !subscription.manual_usage ? percent : 0}%` }} /></span><small>{subscription.manual_usage ? `${days} reported usage days` : `${days} active days · ${coverageDays} observed tracking days`}</small></div>
                  <div className="usage-table-cell" role="cell" data-label="Status"><span className={`usage-status-pill usage-waste-status status-${status.toLowerCase().replaceAll(" ", "-")}`}>{status}</span></div>
                  <div className="usage-table-cell usage-table-cost" role="cell" data-label="Monthly Cost"><strong>{money(subscription.display_monthly_cost)}</strong></div>
                  <div className="usage-table-cell usage-table-insight" role="cell" data-label="Insight"><span>{insight}</span><button type="button" onClick={() => openManualUsage(subscription)}>{subscription.manual_usage ? "Update manual usage" : "Set Usage Manually"}</button>{subscription.manual_usage && <button type="button" className="usage-clear-manual" disabled={manualBusy} onClick={() => clearManualUsage(subscription)}>Clear manual record</button>}</div>
                </article>;
              }) : <p className="usage-empty">Add or sync subscriptions to view usage analysis.</p>}
            </div>
          </div>

          <section className="usage-status-overview" aria-label={`Usage overview for ${periodLabel}`}>
            {USAGE_STATUSES.map((status) => <div key={status} className="usage-status-count"><strong>{analytics.counts[status] || 0}</strong><span>{status}</span></div>)}
          </section>
          <section className="usage-metric-overview" aria-label="Detected usage metrics over the rolling last 30 days">
            <article><strong>{totalUsageDays}</strong><span>Recorded usage days in the last 30 days</span></article><article><strong>{totalActiveMinutes}</strong><span>Detected active minutes in the last 30 days</span></article><article><strong>{lastUsedDate ? new Date(lastUsedDate).toLocaleString() : "—"}</strong><span>Last detected usage</span></article><article><strong>{money(analytics.potentialSavingsMonthly)}</strong><span>Potential monthly savings after 30 observed zero-use days</span></article>
          </section>

        </div>
      </details>



        <details className="analytics-collapsible-panel analytics-panel">
          <AnalyticsSectionSummary Icon={FaWallet} title="Top Services by Payment" description="Services with the highest completed payment totals." />
          <div className="analytics-collapsible-content">{paymentAnalytics.vendors.length ? paymentAnalytics.vendors.map(([name, amount], index) => <div className="usage-payment-vendor" key={name}><span><b className="usage-vendor-rank">{index + 1}</b>{name}</span><strong>{money(amount)}</strong></div>) : <p className="analytics-empty">No service payment data is available for this period.</p>}</div>
        </details>


      {usageGuideOpen && <div className="analytics-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setUsageGuideOpen(false); }}><section className="analytics-detail-modal usage-guide-modal" role="dialog" aria-modal="true" aria-labelledby="usage-guide-title"><button type="button" className="analytics-modal-close" onClick={() => setUsageGuideOpen(false)} aria-label="Close tracking guide">×</button><h2 id="usage-guide-title">How to Enable Usage Tracking</h2><ol><li>Install the supported SubSense AI browser extension. It is currently being prepared and has no Chrome Web Store listing.</li><li>Sign in to SubSense AI using the same account that contains your subscriptions.</li><li>Open the extension popup and enable subscription usage tracking.</li><li>Review the request and grant only required permissions for supported services.</li><li>Visit supported subscription websites normally; only active time on supported domains is measured.</li><li>Return to Analytics to view usage insights after sufficient data is available.</li></ol><p>Until the extension is available, manually confirmed usage is the available alternative.</p><label className="usage-tracker-consent"><input type="checkbox" checked={trackerConsent} onChange={(event) => setTrackerConsent(event.target.checked)} /> I consent to counting active time on supported subscription websites.</label><div className="usage-manual-actions"><button type="button" onClick={() => setUsageGuideOpen(false)}>Close</button><button type="button" disabled={!trackerConsent || trackerBusy} onClick={connectTracker}>{trackerBusy ? "Preparing..." : "Prepare extension connection"}</button></div>{trackerMessage && <p role="status">{trackerMessage}</p>}{trackerToken && <div className="usage-tracker-token"><label htmlFor="usage-connection-token">Scoped connection token</label><textarea id="usage-connection-token" readOnly value={trackerToken} /><button type="button" onClick={async () => { try { await navigator.clipboard.writeText(trackerToken); setTrackerMessage("Connection token copied."); } catch { setTrackerMessage("Select and copy the connection token."); } }}>Copy connection token</button></div>}</section></div>}
      {manualTarget && <div className="analytics-modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setManualTarget(null); }}><form className="analytics-detail-modal usage-manual-modal" role="dialog" aria-modal="true" aria-labelledby="manual-usage-title" onSubmit={submitManualUsage}><button type="button" className="analytics-modal-close" onClick={() => setManualTarget(null)} aria-label="Close manual usage form">×</button><span className="analytics-modal-eyebrow">MANUAL USAGE</span><h2 id="manual-usage-title">Set Usage Manually</h2><label>Subscription service<select required value={manualTarget.id} onChange={(event) => { const next = subscriptions.find((subscription) => String(subscription.id) === event.target.value); if (next) openManualUsage(next); }}>{subscriptions.map((subscription) => <option key={subscription.id} value={subscription.id}>{subscription.service_name}</option>)}</select></label><label>Usage days in the last 30 days<input type="number" min="0" max="30" step="1" required value={manualDays} onChange={(event) => setManualDays(event.target.value)} /></label><label>Last used date{Number(manualDays) === 0 ? <span className="usage-form-hint">Leave blank to confirm no use in this 30-day period.</span> : null}<input type="date" max={new Date().toISOString().slice(0, 10)} value={manualLastUsed} onChange={(event) => setManualLastUsed(event.target.value)} required={Number(manualDays) > 0} /></label><p className="usage-manual-method">Tracking method: Manual. This is user-reported usage, not browser-verified activity.</p>{manualError && <p className="usage-error" role="alert">{manualError}</p>}<div className="usage-manual-actions"><button type="button" className="is-secondary" onClick={() => setManualTarget(null)}>Cancel</button><button type="submit" disabled={manualBusy}>{manualBusy ? "Saving..." : "Save Usage"}</button></div></form></div>}

    </section>
  );
}

function SpendingChart({ data, money, timeLabel = "Month", tall = false }) {
  if (!data.length) return <div className={`analytics-chart-empty${tall ? " is-tall" : ""}`}>No completed payment records are available for this period and selection.</div>;
  return <div className={`analytics-chart${tall ? " is-tall" : ""}`}>
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={data} margin={{ top: 10, right: 10, left: 2, bottom: 20 }}>
        <CartesianGrid stroke="#eee7f7" strokeDasharray="4 4" vertical={false} />
        <XAxis dataKey="label" axisLine={false} tickLine={false} tick={{ fill: "#81758f", fontSize: 11 }} label={{ value: timeLabel, position: "insideBottom", offset: -2, fill: "#81758f", fontSize: 10 }} />
        <YAxis axisLine={false} tickLine={false} tick={{ fill: "#81758f", fontSize: 10 }} tickFormatter={(value) => money(value)} width={78} label={{ value: "Amount", angle: -90, position: "insideLeft", fill: "#81758f", fontSize: 10 }} />
        <Tooltip formatter={(value) => [money(value), "Completed spending"]} contentStyle={{ border: "1px solid #e9ddfb", borderRadius: 12, boxShadow: "0 8px 24px rgba(40,22,70,.12)" }} />
        <Bar dataKey="amount" fill="#8050d7" radius={[7, 7, 0, 0]} maxBarSize={44} />
      </BarChart>
    </ResponsiveContainer>
  </div>;
}

function CategoryChart({ data, money, onSelect, large = false }) {
  if (!data.length) return <div className={`analytics-chart-empty${large ? " is-tall" : ""}`}>No active subscription costs with a recognized category are available.</div>;
  const total = data.reduce((sum, entry) => sum + entry.amount, 0);
  return <div className={`analytics-donut-layout${large ? " is-large" : ""}`}>
    <div className="analytics-donut-chart">
      <ResponsiveContainer width="100%" height="100%">
        <PieChart>
          <Pie data={data} dataKey="amount" nameKey="name" innerRadius="62%" outerRadius="88%" paddingAngle={3} onClick={(entry) => onSelect?.(entry.name)}>
            {data.map((entry, index) => <Cell key={entry.name} fill={CHART_COLORS[index % CHART_COLORS.length]} cursor="pointer" />)}
          </Pie>
          <Tooltip formatter={(value) => [money(value), "Monthly cost"]} contentStyle={{ border: "1px solid #e9ddfb", borderRadius: 12 }} />
        </PieChart>
      </ResponsiveContainer>
      <div className="analytics-donut-center" role="img" aria-label={`Total monthly cost ${money(total)}`}>
        <small>Monthly total</small>
        <strong>{money(total)}</strong>
      </div>
    </div>
    <div className="analytics-donut-legend">{data.map((entry, index) => <button type="button" key={entry.name} onClick={() => onSelect?.(entry.name)}><i style={{ background: CHART_COLORS[index % CHART_COLORS.length] }} /><span>{entry.name}</span><strong>{money(entry.amount)}</strong><small>{total ? `${(entry.amount / total * 100).toFixed(1)}%` : "0%"}</small></button>)}</div>
  </div>;
}

function InsightList({ items, emptyText }) {
  if (!items.length) return <p className="analytics-empty">{emptyText}</p>;
  const icons = { renewal: FaCalendarAlt, usage: FaRedo, spending: FaCoins, baseline: FaChartLine };
  return <div className="analytics-insight-list">{items.map((item) => {
    const Icon = icons[item.kind] || FaChartLine;
    return <article key={item.title} className={`analytics-insight-card insight-${item.kind}`}><span aria-hidden="true"><Icon /></span><div><strong>{item.title}</strong><p>{item.text}</p></div></article>;
  })}</div>;
}
