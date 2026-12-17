import { useEffect } from "react";
import {
  FaTimes,
  FaShieldAlt,
  FaCheckCircle,
  FaExclamationTriangle,
  FaArrowRight,
  FaInfoCircle,
} from "react-icons/fa";
import SourceBadge from "./SourceBadge";
import { formatCurrency } from "../../utils/currency";

/**
 * Cross-Source Duplicate Match Review Modal
 *
 * User Decision Safety:
 * - Displays backend-evaluated match candidate and evidence
 * - Confidence is strictly consumed from backend (never invented)
 * - Evidence factors (reasons) are strictly displayed as provided by API
 * - DOES NOT automatically merge or delete records
 */
export default function MatchReviewModal({ match, onClose }) {
  useEffect(() => {
    function handleKeyDown(e) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  if (!match) return null;

  const subA = match.subscription_a || {};
  const subB = match.subscription_b || {};
  const confidence = Number(match.confidence) || 0;
  const reasons = Array.isArray(match.reasons) ? match.reasons : [];

  const confidenceClass =
    confidence >= 85
      ? "confidence-high"
      : confidence >= 70
      ? "confidence-medium"
      : "confidence-low";

  return (
    <div
      className="payment-modal-backdrop match-review-backdrop"
      onMouseDown={onClose}
    >
      <section
        className="payment-modal match-review-modal"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="match-review-title"
      >
        <button
          className="modal-close"
          onClick={onClose}
          aria-label="Close match review"
        >
          <FaTimes />
        </button>

        <header className="match-review-header">
          <div className="match-review-header-icon">
            <FaExclamationTriangle aria-hidden="true" />
          </div>
          <div>
            <h2 id="match-review-title">Potential Cross-Source Match</h2>
            <p className="match-review-subtitle">
              SubSense AI evaluated these records across different sources and
              flagged them as a candidate duplicate.
            </p>
          </div>
        </header>

        {/* Confidence Banner */}
        <div className={`match-confidence-banner ${confidenceClass}`}>
          <div className="match-confidence-info">
            <span className="match-confidence-label">Match Confidence</span>
            <strong className="match-confidence-value">{confidence}%</strong>
          </div>
          <p className="match-confidence-note">
            {confidence >= 85
              ? "High likelihood of representing the same underlying subscription."
              : "Moderate similarity. Differences in plan or billing cycle may apply."}
          </p>
        </div>

        {/* Side-by-side Record Comparison */}
        <div className="match-comparison-grid">
          {/* Subscription A */}
          <div className="match-record-card">
            <div className="match-record-badge-wrap">
              <span className="match-record-tag">Record 1</span>
              <SourceBadge source={subA.source} size="sm" />
            </div>
            <h3 className="match-record-service">{subA.service_name}</h3>
            <div className="match-record-amount">
              {formatCurrency(subA.amount, subA.currency)}
            </div>
            {subA.billing_cycle && (
              <small className="match-record-cycle">
                Billing: {subA.billing_cycle}
              </small>
            )}
            {subA.id && (
              <div className="match-record-id">ID: #{subA.id}</div>
            )}
          </div>

          <div className="match-vs-divider">
            <FaArrowRight aria-hidden="true" />
          </div>

          {/* Subscription B */}
          <div className="match-record-card">
            <div className="match-record-badge-wrap">
              <span className="match-record-tag">Record 2</span>
              <SourceBadge source={subB.source} size="sm" />
            </div>
            <h3 className="match-record-service">{subB.service_name}</h3>
            <div className="match-record-amount">
              {formatCurrency(subB.amount, subB.currency)}
            </div>
            {subB.billing_cycle && (
              <small className="match-record-cycle">
                Billing: {subB.billing_cycle}
              </small>
            )}
            {subB.id && (
              <div className="match-record-id">ID: #{subB.id}</div>
            )}
          </div>
        </div>

        {/* Why Matched Evidence Section */}
        {reasons.length > 0 && (
          <section className="match-evidence-section">
            <h4>
              <FaShieldAlt aria-hidden="true" /> Why Matched (Backend Evidence)
            </h4>
            <ul className="match-evidence-list">
              {reasons.map((reason, idx) => (
                <li key={idx}>
                  <FaCheckCircle aria-hidden="true" />
                  <span>{reason}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Decision Safety Notice */}
        <div className="match-safety-notice">
          <FaInfoCircle aria-hidden="true" />
          <div>
            <strong>User Decision Safety</strong>
            <p>
              SubSense AI does not automatically merge or delete records. Both
              records remain independently preserved to safeguard your
              historical receipts and provenance across sources.
            </p>
          </div>
        </div>

        <div className="match-review-actions">
          <button
            type="button"
            className="btn-primary-gradient"
            onClick={onClose}
          >
            Keep Both Records Separate
          </button>
          <button
            type="button"
            className="btn-secondary-outline"
            onClick={onClose}
          >
            Close Review
          </button>
        </div>
      </section>
    </div>
  );
}
