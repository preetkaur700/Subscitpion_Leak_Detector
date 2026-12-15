import { useCallback, useEffect, useState } from "react";
import {
  FaCreditCard,
  FaExclamationTriangle,
  FaLayerGroup,
  FaMobileAlt,
  FaRedo,
  FaUniversity,
} from "react-icons/fa";
import { getPaymentRailBreakdown } from "../../services/paymentApi";

function getRailIcon(rail) {
  const r = String(rail || "").toUpperCase();
  if (r === "UPI") return <FaMobileAlt aria-hidden="true" />;
  if (r === "CARD") return <FaCreditCard aria-hidden="true" />;
  if (["NACH", "ACH", "BBPS", "NEFT", "IMPS"].includes(r)) {
    return <FaUniversity aria-hidden="true" />;
  }
  return <FaLayerGroup aria-hidden="true" />;
}

export default function PaymentRailBreakdown({
  selectedRail = "ALL",
  onSelectRail,
  statusFilter = "all",
  refreshKey,
}) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [retryCounter, setRetryCounter] = useState(0);

  const loadBreakdown = useCallback(
    async (signal) => {
      setLoading(true);
      setError("");
      try {
        const res = await getPaymentRailBreakdown({
          status: statusFilter,
          signal,
        });
        setData(res);
      } catch (err) {
        if (err.name === "AbortError") return;
        setError(err.message || "Failed to load payment rail breakdown.");
      } finally {
        setLoading(false);
      }
    },
    [statusFilter]
  );

  useEffect(() => {
    const controller = new AbortController();
    loadBreakdown(controller.signal);
    return () => controller.abort();
  }, [loadBreakdown, refreshKey, retryCounter]);

  const rails = data?.rails || [];
  const totalTxns = Number(data?.total_transactions || 0);
  const totalAll = Number(data?.total_all_transactions || 0);
  const statusCounts = data?.status_counts || {};
  const hasSandbox = Boolean(data?.source_mode?.has_sandbox);

  return (
    <section className="rail-breakdown-card" aria-label="Payment Rail Breakdown">
      <div className="rail-breakdown-header">
        <div className="rail-breakdown-title-wrap">
          <h3>Payment Rail Breakdown</h3>
          {hasSandbox && (
            <span
              className="rail-sandbox-badge"
              title="Includes simulated sandbox bank records (never mixed into production)"
            >
              Sandbox Data
            </span>
          )}
        </div>

        {!loading && !error && totalAll > 0 && (
          <div className="rail-status-summary" aria-label="Transaction status totals">
            <span>Completed: {statusCounts.completed ?? 0}</span>
            {(statusCounts.pending ?? 0) > 0 && (
              <span className="is-pending">Pending: {statusCounts.pending}</span>
            )}
            {(statusCounts.failed ?? 0) > 0 && (
              <span className="is-failed">Failed: {statusCounts.failed}</span>
            )}
            {(statusCounts.refunded ?? 0) > 0 && (
              <span className="is-refunded">Refunded: {statusCounts.refunded}</span>
            )}
          </div>
        )}
      </div>

      {loading ? (
        <div className="rail-skeleton-grid" role="status" aria-label="Loading payment rails">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="rail-skeleton-pill" />
          ))}
        </div>
      ) : error ? (
        <div className="rail-error-state" role="alert">
          <div className="rail-error-msg">
            <FaExclamationTriangle aria-hidden="true" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            className="rail-retry-btn"
            onClick={() => setRetryCounter((c) => c + 1)}
          >
            <FaRedo aria-hidden="true" /> Retry
          </button>
        </div>
      ) : totalAll === 0 ? (
        <p className="rail-empty-state">
          No bank transactions found yet. Sync a connected bank account to view payment rail breakdown.
        </p>
      ) : rails.length === 0 ? (
        <p className="rail-empty-state">
          No transactions match the selected payment status ({statusFilter}).
        </p>
      ) : (
        <div className="rail-pill-grid" role="group" aria-label="Filter payments by rail">
          <button
            type="button"
            className={`rail-pill-btn ${selectedRail === "ALL" ? "is-active" : ""}`}
            onClick={() => onSelectRail && onSelectRail("ALL")}
            aria-pressed={selectedRail === "ALL"}
          >
            <span className="rail-pill-top">
              <FaLayerGroup aria-hidden="true" />
              <strong>All Rails</strong>
            </span>
            <span className="rail-pill-meta">
              <b>{totalTxns}</b> txn{totalTxns === 1 ? "" : "s"} · 100%
            </span>
          </button>

          {rails.map((item) => {
            const isActive = selectedRail === item.rail;
            const hasSpecial =
              (item.failed_count || 0) > 0 ||
              (item.pending_count || 0) > 0 ||
              (item.refunded_count || 0) > 0;

            return (
              <button
                key={item.rail}
                type="button"
                className={`rail-pill-btn ${isActive ? "is-active" : ""}`}
                onClick={() => onSelectRail && onSelectRail(isActive ? "ALL" : item.rail)}
                aria-pressed={isActive}
              >
                <span className="rail-pill-top">
                  {getRailIcon(item.rail)}
                  <strong>{item.rail}</strong>
                </span>
                <span className="rail-pill-meta">
                  <b>{item.transaction_count}</b> txn{item.transaction_count === 1 ? "" : "s"} ·{" "}
                  {item.percentage}%
                </span>
                {hasSpecial && statusFilter === "all" && (
                  <span className="rail-pill-sub">
                    {[
                      item.refunded_count > 0 ? `${item.refunded_count} refunded` : null,
                      item.failed_count > 0 ? `${item.failed_count} failed` : null,
                      item.pending_count > 0 ? `${item.pending_count} pending` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
