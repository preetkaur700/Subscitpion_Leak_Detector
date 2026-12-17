import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useOutletContext } from "react-router-dom";
import {
  FaChartLine,
  FaExclamationTriangle,
  FaGoogle,
  FaLightbulb,
  FaLink,
  FaPlus,
  FaRegClock,
  FaRobot,
  FaShieldAlt,
  FaPaperPlane,
  FaSpinner,
  FaSyncAlt,
  FaExclamationCircle,
  FaInfoCircle,
  FaCalendarAlt,
} from "react-icons/fa";
import { FiChevronDown, FiLogOut, FiSettings } from "react-icons/fi";
import NotificationBell from "../components/dashboard/NotificationBell";
import PageHeader from "../components/dashboard/PageHeader";
import CurrencySelector from "../components/dashboard/CurrencySelector";
import AddSubscriptionModal from "../components/dashboard/AddSubscriptionModal";
import { normalizeCurrency } from "../utils/currency";
import { daysUntilCalendarDate } from "../utils/dateFormat";
import { askAIQuestion } from "../services/aiApi";
import { startGmailConnection, syncGmailSubscriptions } from "../services/gmailApi";
import { getCrossSourceMatches } from "../services/subscriptionService";
import { formatSourceLabel } from "../components/dashboard/SourceBadge";
import { useCurrency } from "../context/CurrencyContext";
import { logoutUser } from "../services/apiClient";

const ACTIVE = new Set(["active"]);
const EMPTY_LIST = Object.freeze([]);

function value(item) {
  return Number(item?.amount) || 0;
}

function dateOf(item) {
  const date = new Date(item.payment_date || item.created_at);
  return Number.isNaN(date.getTime()) ? null : date;
}

function isSuccessfulPayment(payment) {
  const status = String(payment.payment_status || payment.status || "completed").toLowerCase();
  const category = String(payment.category || "").toLowerCase();
  return ["completed", "successful", "succeeded", "settled", "paid"].includes(status) &&
    !category.includes("refund") && category !== "credit";
}

function amountInCurrency(item, currency, convertFn) {
  if (item.converted_amount !== undefined && item.converted_amount !== null) {
    return Number(item.converted_amount) || 0;
  }
  if (normalizeCurrency(item.currency) === currency) return value(item);
  const converted = convertFn?.(item.amount, item.currency);
  return converted !== null && converted !== undefined && Number.isFinite(Number(converted))
    ? Number(converted)
    : 0;
}

function monthlyCost(subscription, baseCurrency, convertFn) {
  const amt = amountInCurrency(subscription, baseCurrency, convertFn);
  const cycle = String(subscription.billing_cycle || "monthly").toLowerCase();
  return cycle.includes("year") || cycle.includes("annual")
    ? amt / 12
    : cycle.includes("half") || cycle.includes("semi") || cycle.includes("biannual")
    ? amt / 6
    : cycle.includes("quarter")
    ? amt / 3
    : cycle.includes("week")
    ? amt * 4.33
    : amt;
}

function daysUntil(val) {
  return daysUntilCalendarDate(val);
}

export default function Insights() {
  const {
    dashboard,
    refreshDashboard,
    selectedAccount,
    selectedCurrency,
    onSelectCurrency,
    onToggleSidebar,
  } = useOutletContext();
  const { baseCurrency, format, convert } = useCurrency();
  const navigate = useNavigate();
  const profileDropdownRef = useRef(null);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const paymentsSource = dashboard.payment_history || EMPTY_LIST;
  const payments = useMemo(() => paymentsSource.filter(isSuccessfulPayment), [paymentsSource]);
  const subscriptions = dashboard.subscription_groups || EMPTY_LIST;
  const leakScore = dashboard.leak_score || null;
  const user = dashboard?.user || {};
  const userName = user.name || user.email || "Account";
  const currency = normalizeCurrency(
    baseCurrency || selectedCurrency || dashboard.fx_metadata?.base_currency || payments[0]?.currency || subscriptions[0]?.currency
  );
  const money = (amount) => format(amount, currency);

  const [syncing, setSyncing] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [crossMatches, setCrossMatches] = useState([]);
  const isConnected = Boolean(dashboard?.gmail_connected);
  const hasData = payments.length > 0 || subscriptions.length > 0;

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

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    getCrossSourceMatches({ account: selectedAccount, signal: controller.signal })
      .then((res) => {
        if (active && res && Array.isArray(res.matches)) {
          setCrossMatches(res.matches);
        }
      })
      .catch(() => {
        if (active) setCrossMatches([]);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [dashboard, selectedAccount]);

  async function connect() {
    try {
      const { authorizationUrl } = await startGmailConnection();
      window.location.assign(authorizationUrl);
    } catch (e) {
      alert(e.message || "Unable to start Gmail connection.");
    }
  }

  async function sync() {
    if (syncing) return;
    setSyncing(true);
    try {
      const targetAccount = selectedAccount || dashboard?.active_account || null;
      await syncGmailSubscriptions(targetAccount);
      if (refreshDashboard) await refreshDashboard();
    } catch (e) {
      if (e.code === "AUTH_EXPIRED") {
        alert("Your Gmail authorization has expired. Reconnect this account to continue syncing.");
      } else {
        alert(e.message || "Unable to sync Gmail.");
      }
    } finally {
      setSyncing(false);
    }
  }

  const data = (() => {
    const paymentValueInBase = (payment) => amountInCurrency(payment, currency, convert);

    const active = subscriptions.filter((s) =>
      ACTIVE.has(String(s.subscription_status || "active").toLowerCase())
    );
    const monthly = active.reduce((sum, s) => sum + monthlyCost(s, currency, convert), 0);
    const upcoming7 = active.filter((s) => {
      const days = daysUntil(s.next_billing_date);
      return days !== null && days >= 0 && days <= 7;
    });
    const upcoming30 = active.filter((s) => {
      const days = daysUntil(s.next_billing_date);
      return days !== null && days >= 0 && days <= 30;
    });

    const byService = new Map();
    payments.forEach((payment) => {
      const key = String(payment.service_name || "Unknown").toLowerCase();
      byService.set(key, [...(byService.get(key) || []), payment]);
    });

    const unusual = [];
    byService.forEach((history) => {
      const ordered = [...history].sort((a, b) => dateOf(a) - dateOf(b));
      const current = ordered.at(-1);
      const previous = ordered.slice(0, -1);
      const typical = previous.length
        ? previous.reduce((sum, p) => sum + paymentValueInBase(p), 0) / previous.length
        : 0;
      const currentVal = paymentValueInBase(current);
      if (previous.length >= 2 && currentVal > typical * 1.5) {
        unusual.push({
          payment: current,
          typical,
          difference: currentVal - typical,
        });
      }
    });

    const now = new Date();
    const currentStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const priorStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const currentPayments = payments.filter((p) => {
      const d = dateOf(p);
      return d && d >= currentStart;
    });
    const currentSpend = currentPayments.reduce((sum, p) => sum + paymentValueInBase(p), 0);
    const priorSpend = payments
      .filter((p) => {
        const d = dateOf(p);
        return d && d >= priorStart && d < currentStart;
      })
      .reduce((sum, p) => sum + paymentValueInBase(p), 0);
    const change = currentSpend - priorSpend;
    const percent = priorSpend ? (change / priorSpend) * 100 : null;
    const contributor = [...currentPayments].sort((a, b) => paymentValueInBase(b) - paymentValueInBase(a))[0];
    const expensive = [...active].sort((a, b) => monthlyCost(b, currency, convert) - monthlyCost(a, currency, convert));
    const topThree = expensive.slice(0, 3).reduce((sum, s) => sum + monthlyCost(s, currency, convert), 0);

    const families = new Map();
    active.forEach((s) => {
      const family = String(s.service_name || "Unknown").trim().split(/\s+/)[0].toLowerCase();
      families.set(family, [...(families.get(family) || []), s]);
    });

    const overlap = [...families.entries()]
      .map(([brand, services]) => ({ brand, services }))
      .find(({ services }) => new Set(services.map((s) => s.service_name.toLowerCase())).size > 1);

    return {
      active,
      monthly,
      upcoming7,
      upcoming30,
      unusual: unusual.sort((a, b) => b.difference - a.difference),
      currentSpend,
      priorSpend,
      change,
      percent,
      contributor,
      expensive,
      topThree,
      overlap,
    };
  })();

  const overview = [
    `You have ${data.active.length} active subscription${data.active.length === 1 ? "" : "s"} costing ${money(data.monthly)}/month.`,
    data.percent !== null
      ? `Your spending ${data.change >= 0 ? "increased" : "decreased"} by ${Math.abs(data.percent).toFixed(1)}% this month.`
      : "More payment history is needed for a month-to-month comparison.",
    `${data.upcoming7.length} subscription${data.upcoming7.length === 1 ? "" : "s"} renew within the next 7 days.`,
    `${data.unusual.length} payment${data.unusual.length === 1 ? "" : "s"} ${data.unusual.length === 1 ? "looks" : "look"} unusual compared with prior payments.`,
  ];

  const cards = [];

  // 1. Unused Subscription Evidence Priority Cards
  const leakCandidates = subscriptions.filter(
    (s) => s.unused_evidence?.is_candidate || s.needs_review
  );
  leakCandidates.slice(0, 3).forEach((s) => {
    const ev = s.unused_evidence;
    const statusLabel = ev?.status_label || "Needs review";
    const conf = ev?.confidence_percentage ? `${ev.confidence_percentage}% confidence` : "";
    const reason = ev?.reason || "Recurring billing detected across multiple cycles.";
    const annualCost = ev?.estimated_annual_cost ?? monthlyCost(s, currency, convert) * 12;
    const lastPayStr = ev?.last_detected_payment?.formatted_date
      ? `Last charge detected on ${ev.last_detected_payment.formatted_date} (${
          ev.last_detected_payment.days_ago !== null
            ? ev.last_detected_payment.days_ago + " days ago"
            : "recent"
        }).`
      : "";
    const evidenceStr = ev?.evidence_found?.length
      ? `Evidence: ${ev.evidence_found.slice(0, 2).join(" ")}`
      : "";

    cards.push({
      priority: ev?.severity === "high" ? "high" : "medium",
      icon: <FaExclamationTriangle />,
      title: `${statusLabel}: ${s.service_name} ${conf ? `(${conf})` : ""}`,
      happened: `${reason} ${lastPayStr}`,
      matters: `Estimated annual recurring cost is ${money(annualCost)}. ${evidenceStr} (Grounding note: Gmail data tracks billing cadence, not personal app logins.)`,
      action: "Review whether this service is still actively used or cancel via provider portal.",
      to: "/subscriptions",
      label: "Review Subscription Evidence",
    });
  });

  // 1b. Cross-Source Duplicate Candidates (Grounded in Backend Evaluator)
  crossMatches.slice(0, 3).forEach((match) => {
    const subA = match.subscription_a || {};
    const subB = match.subscription_b || {};
    const conf = Number(match.confidence) || 0;
    const labelA = formatSourceLabel(subA.source);
    const labelB = formatSourceLabel(subB.source);
    const reasonSummary = match.reasons?.length
      ? match.reasons.slice(0, 2).join(". ")
      : "Identical merchant and amount detected across sources.";

    cards.push({
      priority: conf >= 85 ? "high" : "medium",
      icon: <FaLink />,
      title: `Potential Cross-Source Duplicate: ${subA.service_name} (${conf}% Match)`,
      happened: `This subscription appears across multiple sources: ${labelA} (${money(subA.amount)}) and ${labelB} (${money(subB.amount)}).`,
      matters: `${reasonSummary} Cross-source duplicate subscriptions can lead to accidental double billing.`,
      action: "Review cross-source match candidates in Subscriptions.",
      to: "/subscriptions",
      label: "Review Duplicate Candidates",
    });
  });

  if (data.overlap) {
    cards.push({
      priority: "medium",
      icon: <FaLightbulb />,
      title: "Possible Overlapping Services",
      happened: `You have multiple ${data.overlap.brand} recurring services: ${data.overlap.services
        .map((s) => s.service_name)
        .join(", ")}.`,
      matters: "Similar services are not automatically duplicates; they may cover different features or plans.",
      action: "Review whether both subscriptions are still needed.",
      to: "/subscriptions",
      label: "Review Subscriptions",
    });
  }

  data.unusual.slice(0, 2).forEach(({ payment, typical, difference }) => {
    cards.push({
      priority: "high",
      icon: <FaExclamationTriangle />,
      title: `Unusual ${payment.service_name} payment`,
      happened: `Current payment: ${money(amountInCurrency(payment, currency, convert))} vs typical ${money(typical)}.`,
      matters: `This is ${money(difference)} higher than your previous ${payment.service_name} payments.`,
      action: "Review the payment details and confirm the charge.",
      to: "/payments",
      label: "View Payment",
    });
  });

  data.expensive
    .filter((s) => s.price_change > 0)
    .slice(0, 2)
    .forEach((s) => {
      const pctText = s.price_change_pct ? ` (+${s.price_change_pct}%)` : "";
      const dateText = s.previous_date ? ` since ${new Date(s.previous_date).toLocaleDateString()}` : "";
      cards.push({
        priority: "high",
        icon: <FaChartLine />,
        title: "Price Increase Detected",
        happened: `${s.service_name} increased from ${money(s.previous_amount)} to ${money(s.amount)}${pctText}${dateText}.`,
        matters: `Your recurring cost increased by ${money(s.price_change)}/${s.billing_cycle || "cycle"}; estimated yearly increase: ${money(s.yearly_increase_impact)}.`,
        action: "Review the plan before its next renewal.",
        to: "/subscriptions",
        label: "Review Subscription",
      });
    });

  data.upcoming7.forEach((s) => {
    cards.push({
      priority: "medium",
      icon: <FaRegClock />,
      title: "Upcoming Payment",
      happened: `${s.service_name} renews in ${daysUntil(s.next_billing_date)} day${
        daysUntil(s.next_billing_date) === 1 ? "" : "s"
      } for ${money(amountInCurrency(s, currency, convert))}.`,
      matters: "This expected recurring payment has not yet been added to your successful payment spending.",
      action: "Make sure you still want this subscription before renewal.",
      to: "/subscriptions",
      label: "View Subscription",
    });
  });

  if (data.percent !== null && data.change >= 100 && data.percent >= 5) {
    cards.push({
      priority: data.percent >= 25 ? "high" : "medium",
      icon: <FaChartLine />,
      title: "Spending Spike",
      happened: `This month: ${money(data.currentSpend)} vs ${money(data.priorSpend)} last month (+${data.percent.toFixed(1)}%).`,
      matters: data.contributor
        ? `Largest current-month payment: ${data.contributor.service_name} — ${money(data.contributor.amount)}.`
        : "Your spending is above the previous month.",
      action: "Open Analytics to explore the payment data.",
      to: "/analytics",
      label: "View Analytics",
    });
  }

  return (
    <section className={`dashboard-section insights-page ${data.active.length ? "" : "no-active-subscriptions"}`}>
      <PageHeader title="AI Insights" subtitle="Based on successful payments and verified subscription evidence." Icon={FaLightbulb} onToggleSidebar={onToggleSidebar} className="insights-page-header">
          <button
            className="btn-add-sub-header"
            onClick={() => setShowAddModal(true)}
            title="Add subscription manually"
          >
            <FaPlus /> <span>Add Subscription</span>
          </button>
          <CurrencySelector
            currentCurrency={currency}
            onCurrencyChange={onSelectCurrency}
          />
          <NotificationBell />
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
                {user.picture || user.profile_picture ? (
                  <img src={user.picture || user.profile_picture} alt="" referrerPolicy="no-referrer" />
                ) : userName.charAt(0).toUpperCase()}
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
                  <FiSettings aria-hidden="true" /><span>Account &amp; Theme Settings</span>
                </button>
                <button type="button" role="menuitem" className="header-user-menu-item is-danger" onClick={() => { setProfileMenuOpen(false); logoutUser(); }}>
                  <FiLogOut aria-hidden="true" /><span>Logout</span>
                </button>
              </div>
            )}
          </div>
      </PageHeader>

      {/* Non-intrusive alert banner if Gmail is not connected */}
      {!isConnected && (
        <div className="gmail-alert-banner">
          <div className="gmail-alert-content">
            <FaGoogle className="gmail-alert-icon" />
            <div>
              <strong>Connect Gmail for Automatic Detection</strong>
              <p>
                You skipped Gmail connection. Connect your Gmail account to automatically scan receipts, detect renewals, and identify price increases.
              </p>
            </div>
          </div>
          <button className="connect-prompt-btn-sm" onClick={connect}>
            <FaGoogle /> Connect Gmail
          </button>
        </div>
      )}
      {isConnected && !hasData && (
        <div className="gmail-alert-banner insights-sync-note">
          <div className="gmail-alert-content">
            <FaGoogle className="gmail-alert-icon" />
            <div>
              <strong>No financial records found yet</strong>
              <p>Scan Gmail receipts or add a subscription to start building your spending overview.</p>
            </div>
          </div>
          <button className="connect-prompt-btn-sm" onClick={sync} disabled={syncing}>
            <FaSyncAlt className={syncing ? "spin-icon" : ""} /> {syncing ? "Scanning receipts…" : "Sync Gmail"}
          </button>
        </div>
      )}

      <div className="insights-top-grid">
      {/* Portfolio Leak Score Banner */}
      {leakScore && (
        <section className="portfolio-leak-banner">
          <div className="leak-score-circle-box" style={{ "--leak-risk-color": leakScore.risk_color || "#36a269" }}>
            <FaShieldAlt className="leak-score-indicator" aria-hidden="true" />
            <span className="leak-score-circle-val">
              {leakScore.score}
            </span>
            <span className="leak-score-circle-label">
              {leakScore.risk_level}
            </span>
          </div>
          <div className="leak-banner-details">
            <h3>SubSense Portfolio Leak Score <FaInfoCircle title="Calculated from payment cadence, renewal history, account age, and verified Gmail receipts." aria-label="Score details" /></h3>
            <p>
              Grounded strictly in payment cadence, renewal history, age, and verified Gmail receipts. SubSense AI never fabricates app login or usage data.
            </p>
            <div className="leak-banner-stats">
              <span className="leak-banner-stat-pill">
                Flagged for Review: <strong>{leakScore.candidates_count}</strong>
              </span>
              <span className="leak-banner-stat-pill">
                Potential Annual Savings: <strong>{money(leakScore.potential_annual_savings)}</strong>
              </span>
            </div>
          </div>
          <Link to="/subscriptions" className="recurring-alert-btn">
            Review Candidates →
          </Link>
        </section>
      )}
      {!leakScore && (
        <section className="portfolio-leak-banner portfolio-leak-unavailable">
          <div className="leak-score-circle-box">
            <FaShieldAlt className="leak-score-indicator" aria-hidden="true" />
            <span className="leak-score-circle-val">—</span>
            <span className="leak-score-circle-label">Awaiting data</span>
          </div>
          <div className="leak-banner-details">
            <h3>SubSense Portfolio Leak Score <FaInfoCircle title="Calculated from payment cadence, renewal history, account age, and verified Gmail receipts." aria-label="Score details" /></h3>
            <p>There is not enough subscription evidence to calculate a score yet.</p>
          </div>
        </section>
      )}

      <section className="recurring-cost-alert">
        <div className="recurring-alert-content">
          <span className="recurring-alert-icon"><FaLightbulb /></span>
          <div className="recurring-alert-text">
            <h2>Recurring Cost Alert</h2>
            <p>Your active subscriptions cost <b>{money(data.monthly)}/month</b> or <b>{money(data.monthly * 12)}/year</b>.</p>
            <small>
              {data.active.length
                ? `Your 3 most expensive subscriptions account for ${data.monthly ? ((data.topThree / data.monthly) * 100).toFixed(0) : 0}% of recurring spending.`
                : "No active subscriptions detected yet."}
            </small>
          </div>
        </div>
        <Link to="/subscriptions" className="recurring-alert-btn">View Subscriptions</Link>
      </section>
      </div>

      <div className="insights-overview-grid">
      <section className="ai-overview">
        <div className="ai-overview-header">
          <span className="ai-overview-icon">
            <FaShieldAlt />
          </span>
          <h2>AI Financial Overview</h2>
        </div>
        <div className="ai-overview-facts">
          {overview.map((line, index) => (
            <div className="overview-fact" key={line}>
              <span className="overview-fact-icon" aria-hidden="true">
                {index === 0 ? <FaShieldAlt /> : index === 1 ? <FaChartLine /> : index === 2 ? <FaRegClock /> : <FaExclamationTriangle />}
              </span>
              <p>{line}</p>
            </div>
          ))}
        </div>
      </section>
        <section className="priority-insights-panel">
          <h2 className="insights-section-title">Priority insights</h2>
          <div className="insight-cards">
            {cards.length ? (
              cards.map((card, index) => (
                <article className={`priority-card ${card.priority}`} key={`${card.title}-${index}`}>
                  <header>
                    <div className="priority-badge-box">
                      <span>{card.icon}</span>
                      <b className="priority-pill">{card.priority} priority</b>
                    </div>
                  </header>
                  <h2>{card.title}</h2>
                  <dl className="priority-dl">
                    <div>
                      <dt>What happened?</dt>
                      <dd>{card.happened}</dd>
                    </div>
                    <div>
                      <dt>Why it matters</dt>
                      <dd>{card.matters}</dd>
                    </div>
                    <div>
                      <dt>What can I do?</dt>
                      <dd>{card.action}</dd>
                    </div>
                  </dl>
                  <Link to={card.to} className="priority-card-action">
                    {card.label}
                  </Link>
                </article>
              ))
            ) : (
              <article className="priority-card low">
                <header>
                  <div className="priority-badge-box">
                    <span>
                      <FaLightbulb />
                    </span>
                    <b className="priority-pill">low priority</b>
                  </div>
                </header>
                <h2>No urgent insights</h2>
                <p>Keep scanning Gmail as new successful payments and renewals arrive.</p>
              </article>
            )}
          </div>
        </section>
      </div>
      <div className="insights-bottom-grid">
        <aside className="next-30-card">
          <h2>
            <span className="next-30-heading-icon"><FaCalendarAlt aria-hidden="true" /></span>
            Next 30 Days
            <small>Expected, not actual spending</small>
          </h2>
          {data.upcoming30.map((s) => (
            <div key={s.id} className="next-30-item">
              <span className="next-30-item-icon"><FaRegClock aria-hidden="true" /></span>
              <div className="next-30-details">
                <span>{s.service_name}</span>
                <small>Renews in {daysUntil(s.next_billing_date)} day{daysUntil(s.next_billing_date) === 1 ? "" : "s"}</small>
              </div>
              <b className="next-30-amount">{money(amountInCurrency(s, currency, convert))}</b>
            </div>
          ))}
          <strong className="next-30-total">
            <span>Expected total:</span>
            <span>{money(data.upcoming30.reduce((sum, s) => sum + amountInCurrency(s, currency, convert), 0))}</span>
          </strong>
          {!data.upcoming30.length && (
            <p className="next-30-empty">No upcoming recurring payments detected.</p>
          )}
        </aside>
        <AskAI hasData={hasData} selectedAccount={selectedAccount} />
      </div>

      <AddSubscriptionModal
        isOpen={showAddModal}
        onClose={() => setShowAddModal(false)}
        onAdded={refreshDashboard}
      />
    </section>
  );
}

function AskAI({ hasData, selectedAccount }) {
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [currentPrompt, setCurrentPrompt] = useState("");
  const requestInFlightRef = useRef(false);

  const suggestedQuestions = [
    "Why did my spending increase?",
    "Which subscriptions look unnecessary?",
    "How much can I save?",
    "Which subscription increased in price?",
  ];

  async function handleAsk(q) {
    const query = (q || question).trim();
    if (!query || requestInFlightRef.current) return;
    requestInFlightRef.current = true;
    setError(null);
    setLoading(true);
    setCurrentPrompt(query);
    try {
      const res = await askAIQuestion(query, { account: selectedAccount });
      setAnswer(res);
    } catch (err) {
      setError(err.message || "Unable to get an answer from SubSense AI.");
    } finally {
      requestInFlightRef.current = false;
      setLoading(false);
    }
  }

  function handleChipClick(chip) {
    setQuestion(chip);
    handleAsk(chip);
  }

  return (
    <section className="ask-ai-card" aria-label="Ask SubSense AI">
      <div className="ask-ai-header">
        <span className="ask-ai-avatar">
          <FaRobot />
        </span>
        <div>
          <p className="ask-ai-kicker">AI FINANCIAL INTELLIGENCE</p>
          <h2>Ask SubSense AI</h2>
          <small>Ask natural-language questions about your subscriptions, spending trends, and leaks.</small>
        </div>
      </div>

      {!hasData ? (
        <div className="ask-ai-empty">
          <FaExclamationCircle />
          <p>No payment records have been scanned yet. Connect your Gmail to let SubSense AI analyze your spending.</p>
          <Link to="/settings" className="ask-ai-link">
            Connect Gmail in Settings →
          </Link>
        </div>
      ) : (
        <div className="ask-ai-body">
          <div className="ask-ai-chips">
            {suggestedQuestions.map((q) => (
              <button
                key={q}
                type="button"
                className={`ask-ai-chip ${currentPrompt === q ? "active" : ""}`}
                disabled={loading}
                onClick={() => handleChipClick(q)}
              >
                {q}
              </button>
            ))}
          </div>

          <form
            className="ask-ai-input-form"
            onSubmit={(e) => {
              e.preventDefault();
              handleAsk();
            }}
          >
            <input
              type="text"
              placeholder="Ask anything (e.g. Which subscriptions look unnecessary?)"
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              disabled={loading}
              maxLength={250}
            />
            <button
              type="submit"
              disabled={!question.trim() || loading}
              aria-label="Ask question"
            >
              {loading ? <FaSpinner className="ask-ai-spin" /> : <FaPaperPlane />}
              <span>{loading ? "Thinking..." : "Ask"}</span>
            </button>
          </form>

          {error && (
            <div className="ask-ai-error" role="alert">
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                <FaExclamationCircle />
                <span>{error}</span>
              </div>
              <button type="button" onClick={() => handleAsk(currentPrompt)}>
                Try Again
              </button>
            </div>
          )}

          {loading && (
            <div className="ask-ai-loading" role="status" aria-live="polite">
              <FaSpinner className="ask-ai-spin" />
              <span>SubSense AI is reviewing your subscriptions and spending data...</span>
            </div>
          )}

          {answer && (
            <div className="ask-ai-response" role="region" aria-label="SubSense AI response" aria-live="polite">
              <div className="ask-ai-response-meta">
                <b>SubSense AI Answer</b>
                {answer.provider && <small>Engine: {answer.provider}</small>}
              </div>
              <div className="ask-ai-answer-text">{answer.answer}</div>
              {answer.note && (
                <div className="ask-ai-note">
                  <FaExclamationCircle style={{ marginTop: "2px", flexShrink: 0 }} />
                  <span>{answer.note}</span>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
