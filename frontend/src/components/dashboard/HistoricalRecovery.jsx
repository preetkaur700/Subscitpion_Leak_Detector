import { useCallback, useEffect, useMemo, useState } from "react";
import {
  LuCheck,
  LuClock,
  LuExternalLink,
  LuHistory,
  LuMail,
  LuFilter,
  LuPencil,
  LuRefreshCw,
  LuSearch,
  LuShieldAlert,
  LuX,
} from "react-icons/lu";
import {
  getHistoricalSubscriptions,
  startHistoricalGmailScan,
  getHistoricalScanStatus,
  verifyHistoricalSubscription,
  updateSubscription,
} from "../../services/subscriptionService";
import { startGmailConnection } from "../../services/gmailApi";
import { formatCalendarDate } from "../../utils/dateFormat";
import { buildGmailUrl, openGmailSafely, isMobileOrSmallScreen } from "../../utils/gmailUrlHelper";
import { useCurrency } from "../../context/CurrencyContext";

const FILTER_OPTIONS = [
  { value: "all", label: "All" },
  { value: "cancelled", label: "Cancelled" },
  { value: "expired", label: "Expired" },
  { value: "previously_active", label: "Previously Active" },
  { value: "needs_verification", label: "Needs Verification" },
];

const STATUS_LABELS = {
  cancelled: "Cancelled",
  expired: "Expired",
  paused: "Previously Active",
  previously_active: "Previously Active",
  needs_verification: "Needs Verification",
};

function fmtDate(value) {
  return formatCalendarDate(value, "en-IN", { day: "2-digit", month: "short", year: "numeric" }, "—");
}

function avatarColor(name = "") {
  const colors = ["#7c3aed", "#6587e8", "#56b98e", "#d670a2", "#d6a65a", "#42a5bf"];
  return colors[[...name].reduce((acc, ch) => acc + ch.charCodeAt(0), 0) % colors.length];
}

export default function HistoricalRecovery({
  selectedAccount,
  isConnected,
  currency,
  onRecoveredChange,
}) {
  const { format } = useCurrency();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [report, setReport] = useState(null);
  const [statusFilter, setStatusFilter] = useState("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [lookbackMonths, setLookbackMonths] = useState(24);
  const [scanJob, setScanJob] = useState(null);
  const [startingScan, setStartingScan] = useState(false);
  const [scanError, setScanError] = useState(null);
  const [selectedItem, setSelectedItem] = useState(null);
  const [modalMode, setModalMode] = useState("history"); // 'history' | 'edit'
  const [actionBusyId, setActionBusyId] = useState(null);

  const loadReport = useCallback(
    async ({ signal, showSpinner = false } = {}) => {
      if (showSpinner) {
        setLoading(true);
      }
      setError(null);
      try {
        const data = await getHistoricalSubscriptions({
          account: selectedAccount,
          baseCurrency: currency,
          signal,
        });
        setReport(data);
        if (data?.latest_scan) {
          setScanJob(data.latest_scan);
        }
      } catch (err) {
        if (err.name === "AbortError") return;
        setError(err.message || "Failed to load historical subscription recovery.");
      } finally {
        setLoading(false);
      }
    },
    [selectedAccount, currency]
  );

  useEffect(() => {
    const controller = new AbortController();
    Promise.resolve().then(() => {
      if (!controller.signal.aborted) {
        loadReport({ signal: controller.signal, showSpinner: true });
      }
    });
    return () => controller.abort();
  }, [loadReport]);

  // Poll scan job progress while queued or running without blocking the page
  useEffect(() => {
    if (!scanJob || !["queued", "running"].includes(scanJob.status)) {
      return undefined;
    }

    const timer = setInterval(async () => {
      try {
        const res = await getHistoricalScanStatus(scanJob.id);
        if (res?.job) {
          setScanJob(res.job);
          if (!["queued", "running"].includes(res.job.status)) {
            await loadReport();
            if (onRecoveredChange) await onRecoveredChange();
          }
        }
      } catch {
        // Keep polling transiently unless unmounted
      }
    }, 2000);

    return () => clearInterval(timer);
  }, [scanJob, loadReport, onRecoveredChange]);

  async function handleStartScan(retryJobId = null) {
    if (startingScan) return;
    setStartingScan(true);
    setScanError(null);
    try {
      const res = await startHistoricalGmailScan({
        lookbackMonths,
        account: selectedAccount,
        retryJobId,
      });
      if (res?.job) {
        setScanJob(res.job);
      }
    } catch (err) {
      setScanError({ message: err.message, code: err.code });
    } finally {
      setStartingScan(false);
    }
  }

  async function handleQuickVerify(item, nextStatus) {
    const confirmMsg =
      nextStatus === "cancelled"
        ? `Mark "${item.service_name}" as Cancelled?`
        : `Restore/confirm "${item.service_name}" as ${STATUS_LABELS[nextStatus] || nextStatus}?`;
    if (!window.confirm(confirmMsg)) return;

    setActionBusyId(item.id);
    try {
      await verifyHistoricalSubscription(item.id, { status: nextStatus });
      await loadReport();
      if (onRecoveredChange) await onRecoveredChange();
      if (selectedItem?.id === item.id) {
        setSelectedItem(null);
      }
    } catch (err) {
      window.alert(err.message || "Unable to update status.");
    } finally {
      setActionBusyId(null);
    }
  }

  const allItems = useMemo(() => report?.subscriptions || [], [report]);
  const summary = useMemo(
    () =>
      report?.summary || {
        total_discovered: 0,
        cancelled: 0,
        expired: 0,
        previously_active: 0,
        needs_verification: 0,
        potentially_forgotten: 0,
        total_historical_spend: 0,
        yearly_historical_spend: 0,
        monthly_historical_spend: 0,
        base_currency: currency || "INR",
      },
    [report, currency]
  );

  const filteredItems = useMemo(() => {
    return allItems.filter((item) => {
      if (statusFilter !== "all" && item.status !== statusFilter) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        const nameMatch = String(item.service_name || "").toLowerCase().includes(q);
        const evMatch = Array.isArray(item.status_evidence)
          ? item.status_evidence.some((e) => String(e).toLowerCase().includes(q))
          : false;
        if (!nameMatch && !evMatch) return false;
      }
      return true;
    });
  }, [allItems, statusFilter, searchQuery]);

  const isScanning = scanJob && ["queued", "running"].includes(scanJob.status);
  const scanPct =
    scanJob?.total_candidates > 0
      ? Math.min(100, Math.round(((scanJob.scanned_emails || 0) / scanJob.total_candidates) * 100))
      : isScanning
      ? 15
      : 100;

  return (
    <div className="historical-recovery-wrap" aria-label="Historical Subscription Recovery">
      {/* Scan Controls & Progress Bar */}
      <section className="historical-scan-card">
        <div className="historical-scan-info">
          <div className="historical-scan-title-row">
            <span className="historical-title-icon-wrap" aria-hidden="true"><LuMail className="historical-title-icon" /></span>
            <h2>Historical Gmail Recovery</h2>
          </div>
          <p>
            Scan 12–36 months of Gmail receipts, renewals, trials, and cancellations.
          </p>
          <small className="historical-scan-safety">Unverified old plans are never automatically marked cancelled.</small>
        </div>

        <div className="historical-scan-actions">
          <select
            className="sub-filter-select"
            value={lookbackMonths}
            aria-label="Scan lookback period"
            onChange={(e) => setLookbackMonths(Number(e.target.value))}
            disabled={isScanning}
          >
            <option value={12}>Last 12 Months</option>
            <option value={24}>Last 24 Months</option>
            <option value={36}>Last 36 Months</option>
          </select>

          <button
            type="button"
            className="subscription-refresh-btn"
            onClick={() => handleStartScan()}
            disabled={!isConnected || startingScan || isScanning}
          >
            <LuRefreshCw className={isScanning || startingScan ? "subscription-spin" : ""} aria-hidden="true" />
            <span>
              {isScanning
                ? "Scanning History..."
                : startingScan
                ? "Starting..."
                : "Scan Gmail History"}
            </span>
          </button>
        </div>
      </section>

      {/* Active / Failed Scan Progress Banner */}
      {(isScanning || scanJob?.status === "failed" || scanJob?.status === "rate_limited" || scanError) && (
        <div
          className={`historical-progress-banner ${
            scanJob?.status === "failed" || scanJob?.status === "rate_limited" || scanError
              ? "is-error"
              : ""
          }`}
          role="status"
        >
          {isScanning ? (
            <>
              <div className="historical-progress-head">
                <strong>
                  Scanning {scanJob.lookback_months} months of Gmail history
                  {scanJob.account_email ? ` (${scanJob.account_email})` : ""}...
                </strong>
                <span>
                  {scanJob.scanned_emails || 0}
                  {scanJob.total_candidates ? ` / ${scanJob.total_candidates} emails` : " emails"}
                </span>
              </div>
              <div className="historical-progress-track">
                <div className="historical-progress-fill" style={{ width: `${scanPct}%` }} />
              </div>
            </>
          ) : (
            <div className="historical-progress-error-row">
              <span>
                {scanError?.message || scanJob?.error_message || "Historical Gmail scan did not finish."}
              </span>
              <div className="historical-progress-error-btns">
                {(scanError?.code === "AUTH_EXPIRED" || scanJob?.error_code === "AUTH_EXPIRED") ? (
                  <button
                    type="button"
                    className="connect-prompt-btn-sm"
                    onClick={async () => {
                      const { authorizationUrl } = await startGmailConnection();
                      window.location.assign(authorizationUrl);
                    }}
                  >
                    Reconnect Gmail
                  </button>
                ) : (
                  <button
                    type="button"
                    className="sub-clear-filter-btn"
                    onClick={() => handleStartScan(scanJob?.id || null)}
                  >
                    Retry Scan
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {/* 5 Summary Cards */}
      <div className="historical-summary-grid">
        <article className="historical-summary-verified">
          <span className="historical-summary-label"><i aria-hidden="true"><LuCheck /></i>Verified Historical</span>
          <strong>{summary.total_discovered}</strong>
        </article>
        <article className="historical-summary-cancelled">
          <span className="historical-summary-label"><i aria-hidden="true"><LuX /></i>Cancelled</span>
          <strong>{summary.cancelled}</strong>
        </article>
        <article className="historical-summary-expired">
          <span className="historical-summary-label"><i aria-hidden="true"><LuClock /></i>Expired</span>
          <strong>{summary.expired}</strong>
        </article>
        <article className="historical-summary-previous">
          <span className="historical-summary-label"><i aria-hidden="true"><LuHistory /></i>Previously Active</span>
          <strong>{summary.previously_active || 0}</strong>
        </article>
        <article className={`historical-summary-needs-verification ${summary.needs_verification > 0 ? "is-highlight-warning" : ""}`}>
          <span className="historical-summary-label"><i aria-hidden="true"><LuShieldAlert /></i>Needs Verification</span>
          <strong>{summary.needs_verification}</strong>
        </article>
      </div>

      {/* Distinct Historical Spending Analytics Strip */}
      <section className="historical-spend-strip" aria-label="Historical spending analytics">
        <div>
          <span>Total Historical Spend</span>
          <strong>{format(summary.total_historical_spend, summary.base_currency)}</strong>
          <small>Verified historical completed charges</small>
        </div>
        <div>
          <span>Past 12 Months Spend</span>
          <strong>{format(summary.yearly_historical_spend, summary.base_currency)}</strong>
          <small>Historical trailing 12-month spend</small>
        </div>
        <div>
          <span>This Month (Historical)</span>
          <strong>{format(summary.monthly_historical_spend, summary.base_currency)}</strong>
          <small>Completed this month (excludes upcoming)</small>
        </div>
        <div>
          <span>Potentially Forgotten</span>
          <strong>{summary.potentially_forgotten}</strong>
          <small>Older active/unverified plans &gt;60 days</small>
        </div>
      </section>

      {/* Filters & Search */}
      <div className="subscriptions-controls-bar historical-controls-bar">
        <div className="historical-controls-heading">
          <LuFilter aria-hidden="true" />
          <div><strong>Search &amp; Filter History</strong><small>Find subscriptions and supporting Gmail evidence.</small></div>
        </div>
        <div className="sub-search-input-wrap">
          <LuSearch className="sub-search-icon" aria-hidden="true" />
          <input
            type="text"
            className="sub-search-input"
            placeholder="Search historical subscriptions or evidence..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            aria-label="Search historical subscriptions"
          />
          {searchQuery && (
            <button
              type="button"
              className="sub-search-clear"
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
            >
              <LuX aria-hidden="true" />
            </button>
          )}
        </div>

        <div className="historical-filter-pills" role="tablist" aria-label="Filter by status">
          {FILTER_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              role="tab"
              aria-selected={statusFilter === opt.value}
              className={`sub-filter-btn ${statusFilter === opt.value ? "active" : ""}`}
              onClick={() => setStatusFilter(opt.value)}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Subscription History Table */}
      <section className="subscriptions-table-card historical-table-card">
        <div className="subscriptions-card-header">
          <h2>
            Subscription History{" "}
            <span className="sub-count-tag">({filteredItems.length})</span>
          </h2>
        </div>

        {loading ? (
          <div className="historical-state-box">Loading historical subscription records...</div>
        ) : error ? (
          <div className="historical-state-box is-error">{error}</div>
        ) : filteredItems.length ? (
          <div className="subscriptions-table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Service Name</th>
                  <th>First Paid</th>
                  <th>Last Paid</th>
                  <th>Completed Total</th>
                  <th>Payments</th>
                  <th>Billing Cycle</th>
                  <th>Historical Status</th>
                  <th>Evidence &amp; Source</th>
                  <th className="subscription-actions-col">Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredItems.map((item) => (
                  <tr
                    key={item.id}
                    className="subscription-row"
                    onClick={() => {
                      setModalMode("history");
                      setSelectedItem(item);
                    }}
                  >
                    <td data-label="Service Name">
                      <div className="sub-service-cell">
                        <span
                          className="subscription-service-icon"
                          style={{ background: avatarColor(item.service_name) }}
                          aria-hidden="true"
                        >
                          {item.service_name?.slice(0, 1).toUpperCase()}
                        </span>
                        <div>
                          <strong className="sub-service-name">{item.service_name}</strong>
                          {item.potentially_forgotten && (
                            <small className="historical-forgotten-tag">Potentially forgotten</small>
                          )}
                        </div>
                      </div>
                    </td>

                    <td data-label="First Paid">
                      {fmtDate(item.first_successful_payment_date || item.first_detected_at)}
                    </td>

                    <td data-label="Last Paid">{fmtDate(item.last_payment_date)}</td>

                    <td data-label="Completed Total">
                      <strong>{format(item.net_completed_amount ?? item.historical_spend_base, item.base_currency)}</strong>
                      {item.refunded_amount_base > 0 && (
                        <small>
                          Net after {format(item.refunded_amount_base, item.base_currency)} refund
                        </small>
                      )}
                    </td>

                    <td data-label="Payments">
                      <strong>{item.completed_payments_count || 0}</strong>
                      <small>
                        {item.completed_payments_count === 1 ? "payment" : "payments"}
                      </small>
                    </td>

                    <td data-label="Billing Cycle">
                      <span className="historical-cycle-text">{item.billing_cycle || "unknown"}</span>
                    </td>

                    <td data-label="Historical Status">
                      <span className={`subscription-status status-${item.status}`}>
                        {STATUS_LABELS[item.status] || item.status}
                      </span>
                    </td>

                    <td data-label="Evidence & Source" className="historical-evidence-cell">
                      <span className="historical-evidence-summary">
                        {item.status_evidence?.[0] || "Verified payment history"}
                      </span>
                      <small>
                        Source: {(item.source || "gmail").toUpperCase()} · {item.status_confidence || 0}%
                      </small>
                    </td>

                    <td
                      data-label="Actions"
                      className="subscription-actions-cell historical-actions-cell"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        className="subscription-view-btn"
                        onClick={() => {
                          setModalMode("history");
                          setSelectedItem(item);
                        }}
                      >
                        View History
                      </button>

                      {item.status === "needs_verification" && (
                        <button
                          type="button"
                          className="historical-action-pill verify"
                          disabled={actionBusyId === item.id}
                          onClick={() => {
                            setModalMode("history");
                            setSelectedItem(item);
                          }}
                        >
                          Verify
                        </button>
                      )}

                      {item.status !== "cancelled" ? (
                        <button
                          type="button"
                          className="historical-action-pill cancel"
                          disabled={actionBusyId === item.id}
                          onClick={() => handleQuickVerify(item, "cancelled")}
                        >
                          Mark Cancelled
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="historical-action-pill restore"
                          disabled={actionBusyId === item.id}
                          onClick={() => handleQuickVerify(item, "active")}
                        >
                          Restore
                        </button>
                      )}
                    </td>
                  </tr>
                ))}

              </tbody>
            </table>
          </div>
        ) : (
          <div className="historical-empty-state">
            <span className="historical-empty-illustration" aria-hidden="true"><LuMail /><LuHistory /></span>
            <h3>No verified historical subscriptions found.</h3>
            <p>Scan Gmail history or adjust your search and status filters to review recovered plans.</p>
          </div>
        )}
      </section>

      {selectedItem && (
        <HistoryDetailsModal
          item={selectedItem}
          initialMode={modalMode}
          onClose={() => setSelectedItem(null)}
          onSaved={async () => {
            await loadReport();
            if (onRecoveredChange) await onRecoveredChange();
          }}
        />
      )}
    </div>
  );
}

function HistoryDetailsModal({ item, initialMode = "history", onClose, onSaved }) {
  const { format } = useCurrency();
  const [editing, setEditing] = useState(initialMode === "edit");
  const [serviceName, setServiceName] = useState(item.service_name || "");
  const [amount, setAmount] = useState(String(item.amount || ""));
  const [billingCycle, setBillingCycle] = useState(item.billing_cycle || "monthly");
  const [verifyNote, setVerifyNote] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  async function handleSaveEdit(e) {
    e.preventDefault();
    setSaving(true);
    try {
      await updateSubscription(item.id, {
        service_name: serviceName,
        amount: Number(amount),
        billing_cycle: billingCycle,
      });
      setEditing(false);
      await onSaved();
      onClose();
    } catch (err) {
      window.alert(err.message || "Failed to save edits.");
    } finally {
      setSaving(false);
    }
  }

  async function handleVerify(nextStatus) {
    setSaving(true);
    try {
      await verifyHistoricalSubscription(item.id, {
        status: nextStatus,
        note: verifyNote.trim() || undefined,
      });
      await onSaved();
      onClose();
    } catch (err) {
      window.alert(err.message || "Failed to update verification status.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="payment-modal-backdrop" onMouseDown={onClose}>
      <section
        className="payment-modal subscription-modal historical-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="hist-modal-title"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <button type="button" className="modal-close" onClick={onClose} aria-label="Close">
          <LuX aria-hidden="true" />
        </button>

        <header className="sub-modal-header">
          <h2>Subscription History</h2>
          <h3 id="hist-modal-title">{item.service_name}</h3>
        </header>

        {item.status === "needs_verification" && (
          <div className="historical-unconfirmed-banner">
            <LuShieldAlert aria-hidden="true" />
            <div>
              <strong>Current status cannot be automatically verified</strong>
              <p>
                No recent renewal or cancellation confirmation was found. SubSense AI will not assume this subscription is cancelled without evidence. Please confirm its current status below.
              </p>
            </div>
          </div>
        )}

        {editing ? (
          <form className="historical-edit-form" onSubmit={handleSaveEdit}>
            <label>
              Service Name
              <input
                type="text"
                value={serviceName}
                onChange={(e) => setServiceName(e.target.value)}
                required
              />
            </label>
            <div className="historical-edit-row">
              <label>
                Amount ({item.currency})
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  required
                />
              </label>
              <label>
                Billing Cycle
                <select value={billingCycle} onChange={(e) => setBillingCycle(e.target.value)}>
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                  <option value="quarterly">Quarterly</option>
                  <option value="half-yearly">Half-Yearly</option>
                  <option value="yearly">Yearly</option>
                </select>
              </label>
            </div>
            <div className="historical-edit-actions">
              <button type="button" className="sub-clear-filter-btn" onClick={() => setEditing(false)}>
                Cancel
              </button>
              <button type="submit" className="subscription-refresh-btn" disabled={saving}>
                {saving ? "Saving..." : "Save Changes"}
              </button>
            </div>
          </form>
        ) : (
          <div className="historical-modal-meta-actions">
            <dl className="sub-modal-dl">
              <div>
                <dt>Status &amp; Confidence</dt>
                <dd>
                  <span className={`subscription-status status-${item.status}`}>
                    {STATUS_LABELS[item.status] || item.status}
                  </span>{" "}
                  ({item.status_confidence || 0}%)
                </dd>
              </div>
              <div>
                <dt>Total Historical Spend</dt>
                <dd>
                  <strong>{format(item.historical_spend_base, item.base_currency)}</strong>{" "}
                  <small>({item.completed_payments_count || 0} completed charges)</small>
                </dd>
              </div>
              <div>
                <dt>First Detected</dt>
                <dd>{fmtDate(item.first_detected_at)}</dd>
              </div>
              <div>
                <dt>Last Payment Date</dt>
                <dd>{fmtDate(item.last_payment_date)}</dd>
              </div>
            </dl>
            <button
              type="button"
              className="sub-clear-filter-btn"
              onClick={() => setEditing(true)}
            >
              <LuPencil aria-hidden="true" /> Edit Subscription
            </button>
          </div>
        )}

        {/* Evidence Summary */}
        {Array.isArray(item.status_evidence) && item.status_evidence.length > 0 && (
          <div className="modal-metadata-card">
            <h4>Status Evidence</h4>
            <ul className="historical-evidence-list">
              {item.status_evidence.map((reason, idx) => (
                <li key={idx}>{reason}</li>
              ))}
            </ul>
          </div>
        )}

        {/* Chronological Multi-Email Event Timeline */}
        <div className="modal-metadata-card">
          <h4>
            <LuClock aria-hidden="true" /> Matched Email &amp; Payment Timeline ({item.timeline?.length || 0})
          </h4>
          {item.timeline?.length ? (
            <ul className="historical-timeline-list">
              {item.timeline.map((ev, idx) => {
                const emailUrl = ev.email_id
                  ? buildGmailUrl({ messageId: ev.email_id, accountEmail: ev.gmail_account_email })
                  : null;
                return (
                  <li key={`${ev.email_id || ev.id || idx}`} className="historical-timeline-row">
                    <div>
                      <strong>{ev.summary}</strong>
                      <small>
                        {fmtDate(ev.date)} · {ev.source}
                        {ev.amount > 0 ? ` · ${format(ev.amount, ev.currency)}` : ""}
                      </small>
                    </div>
                    {emailUrl && (
                      <a
                        href={emailUrl}
                        target={isMobileOrSmallScreen() ? "_self" : "_blank"}
                        rel="noopener noreferrer"
                        className="gmail-original-link"
                        onClick={(e) => openGmailSafely(emailUrl, e)}
                      >
                        Gmail <LuExternalLink aria-hidden="true" />
                      </a>
                    )}
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="historical-empty-note">No historical timeline events recorded yet.</p>
          )}
        </div>

        {/* Manual Status Verification Controls */}
        <div className="historical-verify-panel">
          <input
            type="text"
            className="sub-search-input"
            placeholder="Optional verification note (e.g., Cancelled via settings portal)..."
            value={verifyNote}
            onChange={(e) => setVerifyNote(e.target.value)}
          />
          <div className="historical-verify-buttons">
            <button
              type="button"
              className="historical-action-pill restore"
              disabled={saving}
              onClick={() => handleVerify("active")}
            >
              <LuCheck aria-hidden="true" /> {item.status === "cancelled" ? "Restore Active" : "Confirm Active"}
            </button>
            <button
              type="button"
              className="historical-action-pill cancel"
              disabled={saving}
              onClick={() => handleVerify("cancelled")}
            >
              Mark Cancelled
            </button>
            <button
              type="button"
              className="historical-action-pill expire"
              disabled={saving}
              onClick={() => handleVerify("expired")}
            >
              Mark Expired
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
