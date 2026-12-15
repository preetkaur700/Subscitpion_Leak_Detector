import { useEffect, useState } from "react";
import { FiAlertTriangle, FiCheckCircle, FiRefreshCw, FiTrash2, FiX } from "react-icons/fi";
import {
  disconnectBankConnection,
  getBankAccountsAndConnections,
  getBankConsents,
  getBankTransactions,
  syncBankAccount,
  toggleBankAccountSelection,
} from "../../services/bankApi";

export default function BankAccountDetailsModal({ isOpen, onClose, onUpdated, onOpenStatementUpload }) {
  const [connections, setConnections] = useState([]);
  const [accounts, setAccounts] = useState([]);
  const [consents, setConsents] = useState([]);
  const [transactions, setTransactions] = useState([]);
  const [candidates, setCandidates] = useState([]);
  const [railFilter, setRailFilter] = useState("ALL");
  const [loading, setLoading] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function loadAll() {
    setLoading(true);
    setError("");
    try {
      const [accRes, consRes, txnRes] = await Promise.all([
        getBankAccountsAndConnections(),
        getBankConsents(),
        getBankTransactions(),
      ]);
      setConnections(accRes.connections || []);
      setAccounts(accRes.accounts || []);
      setConsents(consRes.consents || []);
      setTransactions(txnRes.transactions || []);
      setCandidates(txnRes.recurringCandidates || []);
    } catch (err) {
      setError(err.message || "Unable to load bank details.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (isOpen) {
      setMessage("");
      loadAll();
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const activeConnection = connections.find((c) => c.status === "Active") || connections[0] || null;
  const activeConsent =
    consents.find((c) => activeConnection && c.connection_id === activeConnection.id) || consents[0] || null;

  const railCounts = transactions.reduce((acc, t) => {
    const rail = String(t.payment_rail || "OTHER").toUpperCase();
    acc[rail] = (acc[rail] || 0) + 1;
    return acc;
  }, {});
  const orderedRails = ["UPI", "NACH", "BBPS", "CARD", "NEFT", "IMPS", "ACH", "OTHER"].filter(
    (r) => railCounts[r] > 0
  );
  const filteredTransactions =
    railFilter === "ALL"
      ? transactions
      : transactions.filter((t) => String(t.payment_rail || "OTHER").toUpperCase() === railFilter);

  async function handleToggleAccount(account) {
    setError("");
    try {
      await toggleBankAccountSelection(account.id, !account.is_selected);
      setAccounts((prev) =>
        prev.map((a) => (a.id === account.id ? { ...a, is_selected: !a.is_selected } : a))
      );
      if (onUpdated) onUpdated();
    } catch (err) {
      setError(err.message || "Failed to update account selection.");
    }
  }

  async function handleSync() {
    if (!activeConnection || syncing) return;
    setSyncing(true);
    setError("");
    setMessage("");
    try {
      const res = await syncBankAccount({ connectionId: activeConnection.id });
      const syncedLabel = res.lastSyncedAt
        ? new Date(res.lastSyncedAt).toLocaleString("en-IN")
        : new Date().toLocaleString("en-IN");
      const errorCount = Array.isArray(res.detectionErrors) ? res.detectionErrors.length : 0;
      setMessage(
        `Dataset: ${res.totalDatasetTransactions ?? res.fetchedCount ?? 0} · Fetched: ${
          res.fetchedCount ?? 0
        } · Inserted: ${res.insertedCount ?? 0} · Duplicates skipped: ${
          res.duplicateCount ?? 0
        } · Recurring candidates: ${res.recurringCandidatesDetected ?? 0} (Confirmed: ${
          res.confirmedRecurringCount ?? 0
        }) · Rejected non-recurring: ${
          res.rejectedPatternsCount ?? 0
        } · Errors: ${errorCount} · Last synced: ${syncedLabel}`
      );
      await loadAll();
      if (onUpdated) onUpdated();
    } catch (err) {
      setError(err.message || "Unable to sync bank transactions.");
    } finally {
      setSyncing(false);
    }
  }

  async function handleDisconnect() {
    if (!activeConnection || disconnecting) return;
    setDisconnecting(true);
    setError("");
    try {
      await disconnectBankConnection(activeConnection.id);
      setMessage("Bank consent revoked and account disconnected.");
      await loadAll();
      if (onUpdated) onUpdated();
    } catch (err) {
      setError(err.message || "Failed to disconnect bank.");
    } finally {
      setDisconnecting(false);
    }
  }

  return (
    <div className="bank-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="bank-manage-title">
      <div className="bank-modal-card bank-modal-wide">
        <div className="bank-modal-head">
          <div>
            <span className="bank-modal-eyebrow">BANK CONNECTION &amp; CONSENT</span>
            <h3 id="bank-manage-title">Manage Bank Accounts ({activeConnection?.mode === "sandbox" ? "Sandbox" : "Regulated"})</h3>
          </div>
          <button type="button" className="bank-modal-close" onClick={onClose} aria-label="Close modal">
            <FiX />
          </button>
        </div>

        <div className="bank-modal-body">
          {loading ? (
            <p className="bank-muted-text">Loading bank connection details…</p>
          ) : (
            <>
              {activeConnection && (
                <div className="bank-status-summary">
                  <div>
                    <strong>Status:</strong>{" "}
                    <span className={`bank-pill ${activeConnection.status === "Active" ? "pill-active" : "pill-muted"}`}>
                      {activeConnection.status}
                    </span>
                  </div>
                  <div>
                    <strong>Last synced:</strong>{" "}
                    {activeConnection.last_synced_at
                      ? new Date(activeConnection.last_synced_at).toLocaleString("en-IN")
                      : "Not synced yet"}
                  </div>
                  {activeConsent && (
                    <div>
                      <strong>Consent window:</strong> {activeConsent.data_from} → {activeConsent.data_to} (
                      {activeConsent.fetch_frequency})
                    </div>
                  )}
                </div>
              )}

              <div className="bank-consent-section">
                <h4>Authorized Accounts</h4>
                {accounts.length === 0 ? (
                  <p className="bank-muted-text">No authorized bank accounts available.</p>
                ) : (
                  <div className="bank-accounts-list">
                    {accounts.map((acct) => (
                      <label key={acct.id} className="bank-account-row">
                        <input
                          type="checkbox"
                          checked={Boolean(acct.is_selected)}
                          disabled={acct.status !== "Active"}
                          onChange={() => handleToggleAccount(acct)}
                        />
                        <div>
                          <strong>
                            {acct.bank_name} · {acct.masked_account_number}
                          </strong>
                          <small>
                            {acct.account_type} · {acct.status}
                          </small>
                        </div>
                      </label>
                    ))}
                  </div>
                )}
              </div>

              {candidates.length > 0 && (
                <div className="bank-consent-section">
                  <h4>Detected Recurring Candidates (Sandbox Preview)</h4>
                  <div className="bank-preview-list">
                    {candidates.map((c, idx) => (
                      <div key={`${c.merchant}-${idx}`} className="bank-preview-item">
                        <div>
                          <strong>{c.merchant}</strong>
                          <small>
                            {c.category} · {c.occurrences} payments · {c.detectedFrequency} ·{" "}
                            {c.classification === "confirmed" ? "Confirmed" : "Candidate (Needs Review)"} · Confidence{" "}
                            {c.confidence}%
                            {c.gmailOverlapDetected ? " · Matched with Gmail evidence" : ""}
                          </small>
                        </div>
                        <strong>
                          {c.currency} {Number(c.averageAmount).toFixed(2)}
                        </strong>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {transactions.length > 0 && (
                <div className="bank-consent-section">
                  <div className="bank-history-head">
                    <h4>
                      Bank &amp; UPI Transaction History ({filteredTransactions.length}
                      {railFilter !== "ALL" ? ` of ${transactions.length}` : ""})
                    </h4>
                    <div className="bank-rail-filter-pills" role="group" aria-label="Filter bank transactions by payment rail">
                      <button
                        type="button"
                        className={`bank-rail-pill ${railFilter === "ALL" ? "is-active" : ""}`}
                        onClick={() => setRailFilter("ALL")}
                      >
                        All ({transactions.length})
                      </button>
                      {orderedRails.map((rail) => (
                        <button
                          key={rail}
                          type="button"
                          className={`bank-rail-pill ${railFilter === rail ? "is-active" : ""}`}
                          onClick={() => setRailFilter(rail)}
                        >
                          {rail} ({railCounts[rail]})
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="bank-preview-list bank-history-scroll">
                    {filteredTransactions.map((t) => {
                      const rail = String(t.payment_rail || "OTHER").toUpperCase();
                      const isPotRec = Boolean(t.is_potential_recurring || t.recurring_classification === "POTENTIAL_RECURRING");
                      const paySt = String(t.payment_status || "completed").toLowerCase();
                      return (
                        <div key={t.id} className="bank-preview-item bank-upi-history-item">
                          <div className="bank-upi-row-main">
                            <div className="bank-upi-title-line">
                              <strong>{t.merchant}</strong>
                              <span className={`payment-rail-tag ${rail === "UPI" ? "rail-upi" : ""}`}>{rail}</span>
                              {t.merchant_needs_review && (
                                <span className="bank-review-badge">Needs Review</span>
                              )}
                              {isPotRec && (
                                <span className="payment-type potential-recurring bank-mini-pill">
                                  Potential Recurring{t.potential_recurring_cycle ? ` · ${t.potential_recurring_cycle}` : ""}
                                </span>
                              )}
                              {paySt !== "completed" && (
                                <span className={`bank-status-pill is-${paySt}`}>{paySt}</span>
                              )}
                            </div>
                            <small>
                              {t.transaction_date} · {t.bank_name} ({t.masked_account_number})
                              {t.upi_reference ? ` · Ref: ${t.upi_reference}` : ""}
                              {t.confidence !== undefined && t.confidence !== null ? ` · Confidence: ${t.confidence}%` : ""}
                              {` · ${t.source}`}
                            </small>
                          </div>
                          <span className={t.direction === "Credit" ? "txn-credit" : "txn-debit"}>
                            {t.direction === "Credit" ? "+" : "-"}
                            {t.currency} {Number(t.amount).toFixed(2)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}

          {message && (
            <div className="bank-success-box" role="status">
              <FiCheckCircle aria-hidden="true" />
              <span>{message}</span>
            </div>
          )}

          {error && (
            <div className="bank-error-box" role="alert">
              <FiAlertTriangle aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}
        </div>

        <div className="bank-modal-foot">
          {activeConnection && activeConnection.status === "Active" && (
            <>
              <button type="button" className="bank-btn-danger" onClick={handleDisconnect} disabled={disconnecting}>
                <FiTrash2 aria-hidden="true" /> {disconnecting ? "Disconnecting…" : "Disconnect & Revoke Consent"}
              </button>
              <button type="button" className="bank-btn-primary" onClick={handleSync} disabled={syncing}>
                <FiRefreshCw className={syncing ? "spin-icon" : ""} aria-hidden="true" />{" "}
                {syncing ? "Syncing…" : "Sync Bank Transactions"}
              </button>
            </>
          )}
          {onOpenStatementUpload && (
            <button type="button" className="bank-btn-secondary" onClick={onOpenStatementUpload}>
              Upload Bank Statement
            </button>
          )}
          <button type="button" className="bank-btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
