import { FaExclamationTriangle, FaSearchPlus } from "react-icons/fa";
import SourceBadge from "./SourceBadge";
import { formatCurrency } from "../../utils/currency";

/**
 * Cross-Source Match Indicator Banner
 * Surfaces candidate duplicate subscriptions discovered across different sources.
 */
export default function CrossSourceMatchBanner({ matches = [], onReviewMatch }) {
  if (!matches || matches.length === 0) return null;

  return (
    <section
      className="cross-source-matches-card"
      aria-label="Cross-source candidate duplicate subscriptions"
    >
      <header className="cross-source-matches-header">
        <div className="cross-source-icon-wrap">
          <FaExclamationTriangle aria-hidden="true" />
        </div>
        <div>
          <h3>Potential Cross-Source Duplicates Detected</h3>
          <p>
            {matches.length === 1
              ? "1 candidate duplicate subscription identified across different sources."
              : `${matches.length} candidate duplicate subscriptions identified across different sources.`}
          </p>
        </div>
      </header>

      <div className="cross-source-matches-list">
        {matches.map((match, idx) => {
          const subA = match.subscription_a || {};
          const subB = match.subscription_b || {};
          const conf = Number(match.confidence) || 0;

          return (
            <article
              key={idx}
              className="cross-source-match-item"
              aria-labelledby={`match-title-${idx}`}
            >
              <div className="match-item-parties">
                <div className="match-party">
                  <strong className="match-party-name">
                    {subA.service_name}
                  </strong>
                  <span className="match-party-amount">
                    {formatCurrency(subA.amount, subA.currency)}
                  </span>
                  <SourceBadge source={subA.source} size="sm" />
                </div>

                <div className="match-item-vs">vs</div>

                <div className="match-party">
                  <strong className="match-party-name">
                    {subB.service_name}
                  </strong>
                  <span className="match-party-amount">
                    {formatCurrency(subB.amount, subB.currency)}
                  </span>
                  <SourceBadge source={subB.source} size="sm" />
                </div>
              </div>

              <div className="match-item-meta">
                <span className="match-confidence-badge" title="Backend evaluated match confidence">
                  Confidence: <b>{conf}%</b>
                </span>
                <button
                  type="button"
                  className="btn-review-match"
                  onClick={() => onReviewMatch && onReviewMatch(match)}
                >
                  <FaSearchPlus aria-hidden="true" /> Review
                </button>
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
