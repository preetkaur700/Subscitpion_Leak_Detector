import {
  FiCreditCard,
  FiRepeat,
  FiTrendingDown,
  FiBell,
} from "react-icons/fi";
import CountUpModule from "react-countup";
import { currencySymbol, currencyPrecision } from "../../utils/currency";
import { useCurrency } from "../../context/CurrencyContext";

// react-countup is published as CommonJS. Vite can expose its default export
// either directly or under `.default`, depending on dependency optimization.
const CountUp = CountUpModule.default ?? CountUpModule;

export default function SummaryCards({
  summary = {},
  currency,
  activeSubscriptionCount = 0,
  potentialSavings = 0,
  recentActivityCount = 0,
  spendingChangePct = null,
  onCardClick,
}) {
  const { baseCurrency, currencies } = useCurrency();
  const activeCurr = currency || baseCurrency || "INR";
  const sym = currencySymbol(activeCurr, currencies?.custom_currencies);
  const prec = currencyPrecision(activeCurr, currencies?.custom_currencies);

  const hasValidChange =
    typeof spendingChangePct === "number" && Number.isFinite(spendingChangePct);
  const isUp = hasValidChange && spendingChangePct > 0;
  const isDown = hasValidChange && spendingChangePct < 0;

  return (
    <div className="cards summary-cards-grid" role="region" aria-label="Financial Summary Metrics">
      {/* Card 1 – Total Spent */}
      <div className="card summary-card">
        <div className="summary-card-top">
          <span className="summary-card-label">Total Spent</span>
          <span className="summary-card-icon icon-blue" aria-hidden="true">
            <FiCreditCard />
          </span>
        </div>
        <div className="summary-card-value-row">
          <h2 className="summary-card-value">
            {sym}
            <CountUp
              end={Number(summary?.total_spending || 0)}
              decimals={prec}
              duration={0.9}
              separator=","
            />
          </h2>
          {hasValidChange && (
            <span
              className={`summary-delta-pill ${
                isUp ? "delta-up" : isDown ? "delta-down" : "delta-neutral"
              }`}
              title="Month-over-month change compared to previous month"
            >
              {spendingChangePct > 0 ? "+" : ""}
              {spendingChangePct.toFixed(1)}%
            </span>
          )}
        </div>
      </div>

      {/* Card 2 – Active Subscriptions */}
      <div
        className={`card summary-card ${onCardClick ? "is-clickable" : ""}`}
        onClick={() => onCardClick && onCardClick("/subscriptions")}
        role={onCardClick ? "button" : undefined}
        tabIndex={onCardClick ? 0 : undefined}
        onKeyDown={(e) => {
          if (onCardClick && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            onCardClick("/subscriptions");
          }
        }}
      >
        <div className="summary-card-top">
          <span className="summary-card-label">Active Subscriptions</span>
          <span className="summary-card-icon icon-purple" aria-hidden="true">
            <FiRepeat />
          </span>
        </div>
        <div className="summary-card-value-row">
          <h2 className="summary-card-value">
            <CountUp end={Number(activeSubscriptionCount || 0)} duration={0.8} />
          </h2>
        </div>
      </div>

      {/* Card 3 – Potential Savings */}
      <div
        className={`card summary-card ${onCardClick ? "is-clickable" : ""}`}
        onClick={() => onCardClick && onCardClick("/insights")}
        role={onCardClick ? "button" : undefined}
        tabIndex={onCardClick ? 0 : undefined}
        onKeyDown={(e) => {
          if (onCardClick && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            onCardClick("/insights");
          }
        }}
      >
        <div className="summary-card-top">
          <span className="summary-card-label">Potential Savings</span>
          <span className="summary-card-icon icon-green" aria-hidden="true">
            <FiTrendingDown />
          </span>
        </div>
        <div className="summary-card-value-row">
          <h2 className="summary-card-value">
            {sym}
            <CountUp
              end={Number(potentialSavings || 0)}
              decimals={prec}
              duration={0.9}
              separator=","
            />
          </h2>
        </div>
      </div>

      {/* Card 4 – Recent Activity */}
      <div
        className={`card summary-card ${onCardClick ? "is-clickable" : ""}`}
        onClick={() => onCardClick && onCardClick("/notifications")}
        role={onCardClick ? "button" : undefined}
        tabIndex={onCardClick ? 0 : undefined}
        onKeyDown={(e) => {
          if (onCardClick && (e.key === "Enter" || e.key === " ")) {
            e.preventDefault();
            onCardClick("/notifications");
          }
        }}
      >
        <div className="summary-card-top">
          <span className="summary-card-label">Recent Activity</span>
          <span className="summary-card-icon icon-orange" aria-hidden="true">
            <FiBell />
          </span>
        </div>
        <div className="summary-card-value-row">
          <h2 className="summary-card-value">
            <CountUp end={Number(recentActivityCount || 0)} duration={0.8} />
          </h2>
        </div>
      </div>
    </div>
  );
}
