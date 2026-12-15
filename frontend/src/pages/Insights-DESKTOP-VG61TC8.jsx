import { useMemo } from "react";
import { Link, useOutletContext } from "react-router-dom";
import {
  FaChartLine,
  FaExclamationTriangle,
  FaLightbulb,
  FaRegClock,
  FaShieldAlt,
} from "react-icons/fa";
import { formatCurrency, normalizeCurrency } from "../utils/currency";

const ACTIVE = new Set(["active", "upcoming"]);
const EMPTY_LIST = [];
function value(item) {
  return Number(item?.amount) || 0;
}
function dateOf(item) {
  const date = new Date(item.payment_date || item.created_at);
  return Number.isNaN(date.getTime()) ? null : date;
}
function monthlyCost(subscription) {
  const amount = value(subscription);
  const cycle = String(subscription.billing_cycle || "monthly").toLowerCase();
  return cycle.includes("year")
    ? amount / 12
    : cycle.includes("quarter")
      ? amount / 3
      : cycle.includes("week")
        ? amount * 4.33
        : amount;
}
function daysUntil(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? null
    : Math.ceil((date - new Date()) / 86400000);
}

export default function Insights() {
  const { dashboard } = useOutletContext();
  const payments = dashboard.payment_history || EMPTY_LIST;
  const subscriptions = dashboard.subscription_groups || EMPTY_LIST;
  const currency = normalizeCurrency(
    payments[0]?.currency || subscriptions[0]?.currency,
  );
  const money = (amount) => formatCurrency(amount, currency);
  const data = useMemo(() => {
    const active = subscriptions.filter((s) =>
      ACTIVE.has(String(s.subscription_status || "active").toLowerCase()),
    );
    const monthly = active.reduce((sum, s) => sum + monthlyCost(s), 0);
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
        ? previous.reduce((sum, p) => sum + value(p), 0) / previous.length
        : 0;
      if (previous.length >= 2 && value(current) > typical * 1.5)
        unusual.push({
          payment: current,
          typical,
          difference: value(current) - typical,
        });
    });
    const now = new Date();
    const currentStart = new Date(now.getFullYear(), now.getMonth(), 1);
    const priorStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const currentPayments = payments.filter((p) => {
      const d = dateOf(p);
      return d && d >= currentStart;
    });
    const currentSpend = currentPayments.reduce((sum, p) => sum + value(p), 0);
    const priorSpend = payments
      .filter((p) => {
        const d = dateOf(p);
        return d && d >= priorStart && d < currentStart;
      })
      .reduce((sum, p) => sum + value(p), 0);
    const change = currentSpend - priorSpend;
    const percent = priorSpend ? (change / priorSpend) * 100 : null;
    const contributor = [...currentPayments].sort(
      (a, b) => value(b) - value(a),
    )[0];
    const expensive = [...active].sort(
      (a, b) => monthlyCost(b) - monthlyCost(a),
    );
    const topThree = expensive
      .slice(0, 3)
      .reduce((sum, s) => sum + monthlyCost(s), 0);
    const overlap = [...byService.values()].find(
      (list) =>
        list.filter((p) => p.payment_type === "subscription").length > 1 &&
        new Set(list.map((p) => p.service_name)).size > 1,
    );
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
  }, [payments, subscriptions]);
  const overview = [
    `You have ${data.active.length} active subscription${data.active.length === 1 ? "" : "s"} costing ${money(data.monthly)}/month.`,
    data.percent !== null
      ? `Your spending ${data.change >= 0 ? "increased" : "decreased"} by ${Math.abs(data.percent).toFixed(1)}% this month.`
      : "More payment history is needed for a month-to-month comparison.",
    `${data.upcoming7.length} subscription${data.upcoming7.length === 1 ? "" : "s"} renew within the next 7 days.`,
    `${data.unusual.length} payment${data.unusual.length === 1 ? "" : "s"} ${data.unusual.length === 1 ? "looks" : "look"} unusual compared with prior payments.`,
  ];
  const cards = [];
  data.unusual
    .slice(0, 2)
    .forEach(({ payment, typical, difference }) =>
      cards.push({
        priority: "high",
        icon: <FaExclamationTriangle />,
        title: `Unusual ${payment.service_name} payment`,
        happened: `Current payment: ${money(payment.amount)} vs typical ${money(typical)}.`,
        matters: `This is ${money(difference)} higher than your previous ${payment.service_name} payments.`,
        action: "Review the payment details and confirm the charge.",
        to: "/payments",
        label: "View Payment",
      }),
    );
  data.expensive
    .filter((s) => s.price_change > 0)
    .slice(0, 2)
    .forEach((s) =>
      cards.push({
        priority: "high",
        icon: <FaChartLine />,
        title: "Price Increase Detected",
        happened: `${s.service_name} increased from ${money(s.previous_amount)} to ${money(s.amount)}.`,
        matters: `Your recurring cost increased by ${money(s.price_change)}/${s.billing_cycle || "cycle"}; estimated yearly increase: ${money(s.yearly_increase_impact)}.`,
        action: "Review the plan before its next renewal.",
        to: "/subscriptions",
        label: "Review Subscription",
      }),
    );
  data.upcoming7.forEach((s) =>
    cards.push({
      priority: "medium",
      icon: <FaRegClock />,
      title: "Upcoming Payment",
      happened: `${s.service_name} renews in ${daysUntil(s.next_billing_date)} day${daysUntil(s.next_billing_date) === 1 ? "" : "s"} for ${money(s.amount)}.`,
      matters:
        "This expected recurring payment has not yet been added to your successful payment spending.",
      action: "Make sure you still want this subscription before renewal.",
      to: "/subscriptions",
      label: "View Subscription",
    }),
  );
  if (data.percent !== null && data.change > 0)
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
  data.expensive
    .filter((s) => s.needs_review)
    .slice(0, 1)
    .forEach((s) =>
      cards.push({
        priority: "medium",
        icon: <FaLightbulb />,
        title: "Potential Saving Opportunity",
        happened: `${s.service_name} costs ${money(monthlyCost(s))}/month (${money(monthlyCost(s) * 12)}/year).`,
        matters:
          "It is one of your highest recurring expenses and has continued over multiple billing periods.",
        action:
          "Reviewing this subscription could help reduce recurring costs.",
        to: "/subscriptions",
        label: "Review Subscription",
      }),
    );
  return (
    <section className="dashboard-section insights-page">
      <header className="insights-heading">
        <div>
          <p>AI INSIGHTS</p>
          <h1>Your personalized spending intelligence</h1>
          <span>
            Based on successful Gmail payments and detected subscription
            evidence.
          </span>
        </div>
      </header>
      <section className="ai-overview">
        <div>
          <FaShieldAlt />
          <h2>AI Financial Overview</h2>
        </div>
        {overview.map((line) => (
          <p key={line}>{line}</p>
        ))}
      </section>
      <section className="recurring-cost-alert">
        <div>
          <FaLightbulb />
          <div>
            <h2>Recurring Cost Alert</h2>
            <p>
              Your active subscriptions cost <b>{money(data.monthly)}/month</b>{" "}
              or <b>{money(data.monthly * 12)}/year</b>.
            </p>
            <small>
              {data.active.length
                ? `Your 3 most expensive subscriptions account for ${((data.topThree / data.monthly) * 100).toFixed(0)}% of recurring spending.`
                : "No active subscriptions detected yet."}
            </small>
          </div>
        </div>
        <Link to="/subscriptions">View Subscriptions</Link>
      </section>
      <div className="insights-layout">
        <section>
          <h2 className="insights-section-title">Priority insights</h2>
          <div className="insight-cards">
            {cards.length ? (
              cards.map((card, index) => (
                <article
                  className={`priority-card ${card.priority}`}
                  key={`${card.title}-${index}`}
                >
                  <header>
                    <span>{card.icon}</span>
                    <b>{card.priority} priority</b>
                  </header>
                  <h2>{card.title}</h2>
                  <dl>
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
                  <Link to={card.to}>{card.label}</Link>
                </article>
              ))
            ) : (
              <article className="priority-card low">
                <header>
                  <span>
                    <FaLightbulb />
                  </span>
                  <b>low priority</b>
                </header>
                <h2>No urgent insights</h2>
                <p>
                  Keep scanning Gmail as new successful payments and renewals
                  arrive.
                </p>
              </article>
            )}
          </div>
        </section>
        <aside className="next-30-card">
          <h2>
            Next 30 Days <small>Expected, not actual spending</small>
          </h2>
          {data.upcoming30.map((s) => (
            <div key={s.id}>
              <span>
                {s.service_name}
                <small>Renews in {daysUntil(s.next_billing_date)} days</small>
              </span>
              <b>{money(s.amount)}</b>
            </div>
          ))}
          <strong>
            Expected total:{" "}
            {money(data.upcoming30.reduce((sum, s) => sum + value(s), 0))}
          </strong>
          {!data.upcoming30.length && (
            <p>No upcoming recurring payments detected.</p>
          )}
        </aside>
      </div>
    </section>
  );
}
