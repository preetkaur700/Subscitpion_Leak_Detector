import { useEffect, useMemo, useRef, useState } from "react";
import { FiAlertTriangle, FiCheckCircle, FiLock, FiTrash2, FiX } from "react-icons/fi";
import { FaFileUpload, FaSpinner } from "react-icons/fa";
import {
  cancelBankStatementImport,
  confirmBankStatementImport,
  getStatementImports,
  uploadBankStatement,
} from "../../services/bankStatementApi";

const RAIL_OPTIONS = ["UPI", "NACH", "BBPS", "CARD", "NEFT", "IMPS", "ACH", "OTHER"];
const CATEGORY_OPTIONS = [
  "Subscription",
  "Utility/Bill",
  "Loan/EMI",
  "Insurance",
  "Other",
  "Credit",
  "Refund/Reversal",
];

export default function BankStatementImportModal({ isOpen, onClose, onImported }) {
  const [step, setStep] = useState("upload"); // "upload" | "review" | "summary"
  const [selectedFile, setSelectedFile] = useState(null);
  const [dragActive, setDragActive] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [pastImports, setPastImports] = useState([]);

  const [importSession, setImportSession] = useState(null);
  const [rows, setRows] = useState([]);
  const [bankName, setBankName] = useState("Bank Statement");
  const [accountLast4, setAccountLast4] = useState("");
  const [reviewFilter, setReviewFilter] = useState("ALL"); // ALL | UPI | NEEDS_REVIEW | OTHER
  const [summaryResult, setSummaryResult] = useState(null);

  const fileInputRef = useRef(null);

  useEffect(() => {
    if (!isOpen) return;
    getStatementImports()
      .then((res) => setPastImports(res.imports || []))
      .catch(() => setPastImports([]));
  }, [isOpen]);

  function resetModalState() {
    setStep("upload");
    setSelectedFile(null);
    setDragActive(false);
    setUploading(false);
    setConfirming(false);
    setError("");
    setImportSession(null);
    setRows([]);
    setBankName("Bank Statement");
    setAccountLast4("");
    setReviewFilter("ALL");
    setSummaryResult(null);
  }

  async function handleClose() {
    if (step === "review" && importSession?.importId && !confirming) {
      await cancelBankStatementImport(importSession.importId).catch(() => {});
    }
    resetModalState();
    onClose();
  }

  function handleFilePick(file) {
    if (!file) return;
    setError("");
    if (file.size > 5 * 1024 * 1024) {
      setError("Statement file exceeds the 5 MB limit.");
      return;
    }
    setSelectedFile(file);
  }

  async function handleUploadAndParse(e) {
    e?.preventDefault();
    if (!selectedFile || uploading) return;
    setUploading(true);
    setError("");
    try {
      const res = await uploadBankStatement(selectedFile);
      setImportSession(res);
      setRows(res.transactions || []);
      setBankName(res.bankName || "Bank Statement");
      setAccountLast4(res.accountLast4 || "");
      setReviewFilter("ALL");
      setStep("review");
    } catch (err) {
      setError(err.message || "Unable to parse bank statement.");
    } finally {
      setUploading(false);
    }
  }

  function updateRow(previewId, patch) {
    setRows((prev) =>
      prev.map((row) => {
        if (row.previewId !== previewId) return row;
        const updated = { ...row, ...patch };
        if (patch.merchant !== undefined) {
          const clean = String(patch.merchant || "").trim();
          updated.merchantNeedsReview = !clean || /^(?:unknown|unknown merchant|na)$/i.test(clean);
        }
        return updated;
      })
    );
  }

  function toggleAllVisible(included) {
    const visibleSet = new Set(filteredRows.map((r) => r.previewId));
    setRows((prev) => prev.map((r) => (visibleSet.has(r.previewId) ? { ...r, included } : r)));
  }

  const filteredRows = useMemo(() => {
    if (reviewFilter === "UPI") return rows.filter((r) => String(r.paymentRail || "").toUpperCase() === "UPI");
    if (reviewFilter === "NEEDS_REVIEW") return rows.filter((r) => r.merchantNeedsReview || r.warnings?.length > 0);
    if (reviewFilter === "OTHER") return rows.filter((r) => String(r.paymentRail || "").toUpperCase() !== "UPI");
    return rows;
  }, [rows, reviewFilter]);

  const counts = useMemo(() => {
    const included = rows.filter((r) => r.included).length;
    const upi = rows.filter((r) => String(r.paymentRail || "").toUpperCase() === "UPI").length;
    const review = rows.filter((r) => r.merchantNeedsReview || r.warnings?.length > 0).length;
    return { total: rows.length, included, upi, review, other: rows.length - upi };
  }, [rows]);

  async function handleConfirmImport() {
    if (!importSession?.importId || confirming) return;
    setConfirming(true);
    setError("");
    try {
      const payload = {
        bankName,
        accountLast4: accountLast4.trim() || null,
        transactions: rows.map((r) => ({
          previewId: r.previewId,
          included: Boolean(r.included),
          merchant: r.merchant,
          paymentRail: r.paymentRail,
          category: r.category,
          direction: r.direction,
          paymentStatus: r.paymentStatus,
        })),
      };
      const res = await confirmBankStatementImport(importSession.importId, payload);
      setSummaryResult(res);
      setStep("summary");
      await onImported?.(res);
    } catch (err) {
      setError(err.message || "Failed to confirm statement import.");
    } finally {
      setConfirming(false);
    }
  }

  async function handleDiscardPending() {
    if (importSession?.importId) {
      await cancelBankStatementImport(importSession.importId).catch(() => {});
    }
    resetModalState();
  }

  if (!isOpen) return null;

  return (
    <div className="bank-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="stmt-import-title">
      <div className="bank-modal-card bank-modal-wide stmt-import-modal">
        <div className="bank-modal-head">
          <div>
            <span className="bank-modal-eyebrow">WEBSITE BANK STATEMENT IMPORT · PHASE A</span>
            <h3 id="stmt-import-title">
              {step === "upload" && "Upload Bank Statement (PDF, CSV, XLS, XLSX)"}
              {step === "review" && "Review Parsed Transactions Before Importing"}
              {step === "summary" && "Bank Statement Imported"}
            </h3>
          </div>
          <button type="button" className="bank-modal-close" onClick={handleClose} aria-label="Close modal">
            <FiX />
          </button>
        </div>

        <div className="bank-modal-body">
          {step === "upload" && (
            <form onSubmit={handleUploadAndParse} className="stmt-upload-form">
              <div
                className={`stmt-dropzone ${dragActive ? "is-dragging" : ""}`}
                onDragEnter={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragActive(true);
                }}
                onDragLeave={() => setDragActive(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragActive(false);
                  if (e.dataTransfer.files?.[0]) handleFilePick(e.dataTransfer.files[0]);
                }}
                onClick={() => fileInputRef.current?.click()}
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,.csv,.xls,.xlsx"
                  hidden
                  onChange={(e) => handleFilePick(e.target.files?.[0])}
                />
                <FaFileUpload className="stmt-drop-icon" aria-hidden="true" />
                {selectedFile ? (
                  <div className="stmt-selected-file">
                    <strong>{selectedFile.name}</strong>
                    <small>{(selectedFile.size / 1024).toFixed(1)} KB · Ready to parse &amp; review</small>
                  </div>
                ) : (
                  <>
                    <strong>Click or drop your bank statement file here</strong>
                    <small>Supports digital PDF (up to 40 pages), CSV, XLS, and XLSX · Max 5 MB</small>
                  </>
                )}
              </div>

              <div className="stmt-security-note">
                <FiLock aria-hidden="true" />
                <span>
                  Files are validated in memory (zero raw files written to disk). Sensitive UPI VPAs and references are
                  masked &amp; encrypted, and unconfirmed previews expire automatically within 24 hours.
                </span>
              </div>

              {pastImports.length > 0 && (
                <div className="bank-consent-section">
                  <h4>Recent Statement Imports ({pastImports.length})</h4>
                  <div className="bank-preview-list stmt-history-mini">
                    {pastImports.slice(0, 4).map((imp) => (
                      <div key={imp.id} className="bank-preview-item">
                        <div>
                          <strong>
                            {imp.bank_name || "Bank Statement"}
                            {imp.account_last4 ? ` (XXXX${imp.account_last4})` : ""}
                          </strong>
                          <small>
                            {imp.original_filename} · {imp.file_format?.toUpperCase()} · {imp.status}
                          </small>
                        </div>
                        <small>{imp.imported_count ?? imp.total_parsed ?? 0} txns</small>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {error && (
                <div className="bank-error-box" role="alert">
                  <FiAlertTriangle aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}

              <div className="bank-modal-foot">
                <button type="button" className="bank-btn-secondary" onClick={handleClose} disabled={uploading}>
                  Cancel
                </button>
                <button type="submit" className="bank-btn-primary" disabled={!selectedFile || uploading}>
                  {uploading ? (
                    <>
                      <FaSpinner className="spin-icon" aria-hidden="true" /> Parsing Statement…
                    </>
                  ) : (
                    "Parse & Review Transactions"
                  )}
                </button>
              </div>
            </form>
          )}

          {step === "review" && (
            <div className="stmt-review-wrap">
              <div className="stmt-account-meta-bar">
                <label>
                  Source Bank Name
                  <input
                    type="text"
                    maxLength={120}
                    value={bankName}
                    onChange={(e) => setBankName(e.target.value)}
                  />
                </label>
                <label>
                  Account Last 4 Digits (Optional)
                  <input
                    type="text"
                    maxLength={4}
                    placeholder="e.g. 4821"
                    value={accountLast4}
                    onChange={(e) => setAccountLast4(e.target.value.replace(/\D/g, "").slice(0, 4))}
                  />
                </label>
              </div>

              {importSession?.isDuplicateFile && (
                <div className="stmt-warning-banner" role="status">
                  <FiAlertTriangle aria-hidden="true" />
                  <span>
                    Notice: An identical file ({importSession.duplicateDetails?.original_filename}) was imported earlier.
                    Duplicate transactions will still be skipped automatically.
                  </span>
                </div>
              )}

              {Array.isArray(importSession?.warnings) && importSession.warnings.length > 0 && (
                <div className="stmt-warning-banner" role="status">
                  <FiAlertTriangle aria-hidden="true" />
                  <div>
                    <strong>Parsing warnings:</strong>
                    <ul>
                      {importSession.warnings.map((w, idx) => (
                        <li key={idx}>{w}</li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}

              <div className="stmt-review-toolbar">
                <div className="bank-rail-filter-pills" role="group" aria-label="Filter parsed rows">
                  <button
                    type="button"
                    className={`bank-rail-pill ${reviewFilter === "ALL" ? "is-active" : ""}`}
                    onClick={() => setReviewFilter("ALL")}
                  >
                    All ({counts.total})
                  </button>
                  <button
                    type="button"
                    className={`bank-rail-pill ${reviewFilter === "UPI" ? "is-active" : ""}`}
                    onClick={() => setReviewFilter("UPI")}
                  >
                    UPI ({counts.upi})
                  </button>
                  <button
                    type="button"
                    className={`bank-rail-pill ${reviewFilter === "NEEDS_REVIEW" ? "is-active" : ""}`}
                    onClick={() => setReviewFilter("NEEDS_REVIEW")}
                  >
                    Needs Review ({counts.review})
                  </button>
                  <button
                    type="button"
                    className={`bank-rail-pill ${reviewFilter === "OTHER" ? "is-active" : ""}`}
                    onClick={() => setReviewFilter("OTHER")}
                  >
                    Other Rails ({counts.other})
                  </button>
                </div>

                <div className="stmt-bulk-actions">
                  <button type="button" className="stmt-link-btn" onClick={() => toggleAllVisible(true)}>
                    Include visible
                  </button>
                  <button type="button" className="stmt-link-btn" onClick={() => toggleAllVisible(false)}>
                    Exclude visible
                  </button>
                </div>
              </div>

              {filteredRows.length === 0 ? (
                <p className="bank-muted-text">No parsed transactions match the current filter.</p>
              ) : (
                <div className="stmt-review-table-wrap">
                  <table className="stmt-review-table">
                    <thead>
                      <tr>
                        <th>Use</th>
                        <th>Date</th>
                        <th>Merchant &amp; Reference</th>
                        <th>Rail</th>
                        <th>Category</th>
                        <th>Dir</th>
                        <th>Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filteredRows.map((row) => (
                        <tr key={row.previewId} className={!row.included ? "is-excluded" : row.merchantNeedsReview ? "is-needs-review" : ""}>
                          <td>
                            <input
                              type="checkbox"
                              checked={Boolean(row.included)}
                              aria-label={`Include row ${row.rowNumber}`}
                              onChange={(e) => updateRow(row.previewId, { included: e.target.checked })}
                            />
                          </td>
                          <td className="stmt-date-cell">{row.transactionDate}</td>
                          <td>
                            <input
                              type="text"
                              className="stmt-cell-input"
                              value={row.merchant || ""}
                              maxLength={191}
                              onChange={(e) => updateRow(row.previewId, { merchant: e.target.value })}
                            />
                            <div className="stmt-cell-submeta">
                              {row.merchantNeedsReview && <span className="bank-review-badge">Needs Review</span>}
                              {row.upiReference && <span>Ref: {row.upiReference}</span>}
                              <span>Conf: {row.extractionConfidence ?? 75}%</span>
                              {row.warnings?.length > 0 && (
                                <span className="stmt-row-warn" title={row.warnings.join(" ")}>
                                  · {row.warnings[0]}
                                </span>
                              )}
                            </div>
                          </td>
                          <td>
                            <select
                              className="stmt-cell-select"
                              value={row.paymentRail || "OTHER"}
                              onChange={(e) => updateRow(row.previewId, { paymentRail: e.target.value })}
                            >
                              {RAIL_OPTIONS.map((r) => (
                                <option key={r} value={r}>
                                  {r}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <select
                              className="stmt-cell-select"
                              value={row.category || "Other"}
                              onChange={(e) => updateRow(row.previewId, { category: e.target.value })}
                            >
                              {CATEGORY_OPTIONS.map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td>
                            <select
                              className="stmt-cell-select"
                              value={row.direction || "Debit"}
                              onChange={(e) => updateRow(row.previewId, { direction: e.target.value })}
                            >
                              <option value="Debit">Debit</option>
                              <option value="Credit">Credit</option>
                            </select>
                          </td>
                          <td className="stmt-amt-cell">
                            {row.currency} {Number(row.amount || 0).toFixed(2)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {error && (
                <div className="bank-error-box" role="alert">
                  <FiAlertTriangle aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}

              <div className="bank-modal-foot">
                <button type="button" className="bank-btn-danger" onClick={handleDiscardPending} disabled={confirming}>
                  <FiTrash2 aria-hidden="true" /> Discard &amp; Cancel
                </button>
                <button
                  type="button"
                  className="bank-btn-primary"
                  onClick={handleConfirmImport}
                  disabled={confirming || counts.included === 0}
                >
                  {confirming ? "Importing…" : `Confirm & Import (${counts.included} Selected)`}
                </button>
              </div>
            </div>
          )}

          {step === "summary" && summaryResult && (
            <div className="stmt-summary-panel">
              <div className="bank-success-box" role="status">
                <FiCheckCircle aria-hidden="true" />
                <span>
                  Imported <strong>{summaryResult.importedCount}</strong> transactions from{" "}
                  <strong>{summaryResult.bankName}</strong>
                  {summaryResult.accountLast4 ? ` (XXXX${summaryResult.accountLast4})` : ""}. Temporary preview payload
                  was purged immediately.
                </span>
              </div>

              <div className="stmt-summary-metrics">
                <div>
                  <span>Imported</span>
                  <strong>{summaryResult.importedCount}</strong>
                </div>
                <div>
                  <span>Duplicates Skipped</span>
                  <strong>{summaryResult.duplicateCount}</strong>
                </div>
                <div>
                  <span>Excluded by You</span>
                  <strong>{summaryResult.excludedCount}</strong>
                </div>
                <div>
                  <span>Cross-Source Matches</span>
                  <strong>{summaryResult.crossSourceMatchedCount}</strong>
                </div>
                <div>
                  <span>Potential Recurring Candidates</span>
                  <strong>{summaryResult.recurringCandidatesDetected}</strong>
                </div>
              </div>

              <p className="bank-muted-text">
                Recurring UPI patterns are flagged as <code>POTENTIAL_RECURRING</code> for your review on the Payments page.
                No confirmed subscriptions were created automatically.
              </p>

              <div className="bank-modal-foot">
                <button type="button" className="bank-btn-primary" onClick={handleClose}>
                  Done
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
