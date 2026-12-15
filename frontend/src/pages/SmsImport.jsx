import { useEffect, useMemo, useRef, useState } from "react";
import {
  LuMessageSquareText,
  LuUpload,
  LuImage,
  LuFileText,
  LuX,
  LuArrowLeft,
  LuShieldCheck,
  LuCheck,
  LuTriangleAlert,
  LuLink2,
} from "react-icons/lu";
import {
  analyzeSms,
  analyzeSmsFile,
  analyzeSmsImage,
  confirmSmsImport,
  getSmsImports,
  rejectSmsImport,
  updateSmsImport,
} from "../services/smsApi";
import "../styles/smsImport.css";
import "../styles/smsSubscriptionCycle.css";

const empty = {
  merchant_name: "",
  amount: "",
  currency: "INR",
  transaction_date: "",
  transaction_time: "",
  transaction_id: "",
  status: "Unknown",
  transaction_type: "Unknown",
  transaction_direction: "UNKNOWN",
  billing_cycle: "Unknown",
  next_renewal_date: "",
  subscription_start_date: "",
  subscription_status: "active",
  category: "Entertainment",
  notes: "",
  bank_name: "",
  account_last4: "",
  upi_id: "",
  billing_processor: "",
  payment_method: "",
  sender_info: "",
  confidence: 0,
  parsing_method: "deterministic",
  uncertain_fields: [],
  evidence: [],
};

const fields = [
  ["merchant_name", "Merchant / service", "text"],
  ["amount", "Amount", "number"],
  ["currency", "Currency", "text"],
  ["transaction_date", "Transaction date", "date"],
  ["transaction_id", "Transaction / UPI reference", "text"],
  ["transaction_direction", "Direction", ["DEBIT", "CREDIT", "REFUND", "FAILED", "PENDING", "REVERSAL", "UNKNOWN"]],
  ["status", "Payment status", ["Successful", "Failed", "Pending", "Refunded", "Unknown"]],
  ["transaction_type", "Transaction type", ["Subscription", "Subscription Renewal", "Payment", "Refund", "Credit", "Reversal", "Other", "Unknown"]],
  ["billing_cycle", "Billing cycle", ["Daily", "Weekly", "Monthly", "Quarterly", "Half-Yearly", "Yearly", "Unknown"]],
  ["bank_name", "Bank name", "text"],
  ["account_last4", "Account last 4 digits", "text"],
  ["upi_id", "UPI ID / VPA", "text"],
  ["next_renewal_date", "Next renewal date", "date"],
  ["subscription_status", "Subscription status", ["active", "paused", "cancelled", "expired"]],
  ["category", "Category", ["AI Tools", "Entertainment", "Software", "Productivity", "Utilities", "Cloud", "Developer Tools", "Fitness", "Education", "Other"]],
  ["payment_method", "Payment method", "text"],
  ["sender_info", "SMS sender", "text"],
  ["notes", "Notes", "textarea"],
];

function computeUncertainFields(draft) {
  const uncertain = new Set(Array.isArray(draft.uncertain_fields) ? draft.uncertain_fields : []);
  if (!String(draft.merchant_name || "").trim()) uncertain.add("merchant_name");
  else uncertain.delete("merchant_name");
  if (!Number(draft.amount) || Number(draft.amount) <= 0) uncertain.add("amount");
  else uncertain.delete("amount");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.transaction_date || "")) uncertain.add("transaction_date");
  else uncertain.delete("transaction_date");
  if (!draft.transaction_direction || draft.transaction_direction === "UNKNOWN") uncertain.add("transaction_direction");
  else uncertain.delete("transaction_direction");
  if (!draft.status || draft.status === "Unknown") uncertain.add("status");
  else uncertain.delete("status");
  return uncertain;
}

export default function SmsImport() {
  const [mode, setMode] = useState("text");
  const [text, setText] = useState("");
  const [file, setFile] = useState(null);
  const [smsFile, setSmsFile] = useState(null);
  const [preview, setPreview] = useState("");
  const [result, setResult] = useState(null);
  const [batchResult, setBatchResult] = useState(null);
  const [importId, setImportId] = useState(null);
  const [draft, setDraft] = useState(empty);
  const [history, setHistory] = useState([]);
  const [historySummary, setHistorySummary] = useState(null);
  const [busy, setBusy] = useState(false);
  const [progressLabel, setProgressLabel] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [makeSubscription, setMakeSubscription] = useState(false);
  const [renewalDateEdited, setRenewalDateEdited] = useState(false);
  const [editingSavedImport, setEditingSavedImport] = useState(false);
  const inputRef = useRef(null);
  const smsFileInputRef = useRef(null);

  async function refreshHistory() {
    try {
      const data = await getSmsImports();
      setHistory(data.imports || []);
      setHistorySummary(data.summary || null);
    } catch {
      /* page remains usable if history is unavailable */
    }
  }

  useEffect(() => {
    let active = true;
    getSmsImports()
      .then((data) => {
        if (!active) return;
        setHistory(data.imports || []);
        setHistorySummary(data.summary || null);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [preview]);

  function selectFile(next) {
    if (!next) return;
    if (!/image\/(png|jpeg|jpg)/i.test(next.type) || next.size > 5 * 1024 * 1024) {
      setError("Please upload a valid PNG, JPG or JPEG image under 5 MB.");
      return;
    }
    setError("");
    setFile(next);
    setPreview(URL.createObjectURL(next));
  }

  function selectSmsFile(next) {
    if (!next) return;
    const ext = String(next.name || "").toLowerCase().split(".").pop();
    if (!["txt", "csv"].includes(ext) || next.size > 2 * 1024 * 1024) {
      setError("Please upload a valid .txt or .csv SMS export file under 2 MB.");
      return;
    }
    setError("");
    setSmsFile(next);
  }

  function acceptAnalysis(data) {
    setResult(data);
    setImportId(data.import_id);
    setDraft({ ...empty, ...(data.extracted || {}) });
    setEditingSavedImport(false);
    setRenewalDateEdited(false);
    setMakeSubscription(false);
    setNotice(
      data.duplicate
        ? "This SMS has already been analyzed. Review its saved details."
        : data.status === "needs_review"
        ? "Some transaction details need your verification before saving."
        : "SMS analyzed cleanly. Review the details and confirm."
    );
    refreshHistory();
  }

  function calculateRenewalDate(transactionDate, cycle) {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(transactionDate || "") ? new Date(`${transactionDate}T00:00:00`) : new Date();
    if (Number.isNaN(date.getTime())) return "";
    const originalDay = date.getDate();
    if (cycle === "Daily") date.setDate(originalDay + 1);
    else if (cycle === "Weekly") date.setDate(originalDay + 7);
    else if (["Monthly", "Quarterly", "Half-Yearly"].includes(cycle)) {
      const months = cycle === "Monthly" ? 1 : cycle === "Quarterly" ? 3 : 6;
      date.setDate(1);
      date.setMonth(date.getMonth() + months);
      date.setDate(Math.min(originalDay, new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()));
    } else if (cycle === "Yearly") {
      const month = date.getMonth();
      date.setDate(1);
      date.setFullYear(date.getFullYear() + 1);
      date.setMonth(month);
      date.setDate(Math.min(originalDay, new Date(date.getFullYear(), month + 1, 0).getDate()));
    } else return "";
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }

  const autoRenewalDate = useMemo(() => {
    if (!result || renewalDateEdited) return "";
    if (draft.next_renewal_date) return "";
    return calculateRenewalDate(draft.transaction_date || draft.subscription_start_date, draft.billing_cycle);
  }, [result, renewalDateEdited, draft.next_renewal_date, draft.transaction_date, draft.subscription_start_date, draft.billing_cycle]);

  async function analyze() {
    setError("");
    setNotice("");
    setBatchResult(null);
    setBusy(true);
    try {
      if (mode === "text") {
        setProgressLabel("Parsing SMS structure, bank template & cross-source matches...");
        const data = await analyzeSms(text.trim());
        acceptAnalysis(data);
      } else if (mode === "image") {
        setProgressLabel("Reading SMS screenshot and extracting fields...");
        const data = await analyzeSmsImage(file);
        acceptAnalysis(data);
      } else if (mode === "file") {
        setProgressLabel("Scanning SMS export file & checking Gmail duplicates...");
        const data = await analyzeSmsFile(smsFile);
        setBatchResult(data);
        setNotice(
          `Processed ${data.summary?.total || 0} SMS message(s): ${data.summary?.parsed || 0} ready, ${data.summary?.needs_review || 0} need review, ${data.summary?.duplicates || 0} duplicates, ${data.summary?.failed_or_rejected || 0} skipped/rejected.`
        );
        refreshHistory();
      }
    } catch (err) {
      setError(err.message || "Unable to analyze SMS. Please verify the message format.");
    } finally {
      setBusy(false);
      setProgressLabel("");
    }
  }

  async function save() {
    if (makeSubscription && !["Daily", "Weekly", "Monthly", "Quarterly", "Half-Yearly", "Yearly"].includes(draft.billing_cycle)) {
      setError("Choose a billing cycle to add this subscription and calculate its next renewal date.");
      return;
    }
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const payloadDraft =
        !draft.next_renewal_date && autoRenewalDate
          ? { ...draft, next_renewal_date: autoRenewalDate }
          : draft;
      const data = editingSavedImport
        ? await updateSmsImport(importId, payloadDraft)
        : await confirmSmsImport({ import_id: importId, extracted: payloadDraft, create_subscription: makeSubscription });
      setNotice(
        editingSavedImport
          ? "Saved changes to this SMS payment and linked subscription."
          : data.duplicate
          ? data.message || "Matched existing payment without duplicating spending."
          : "Saved to your Payments" + (data.subscription_id ? " and Subscriptions." : ".")
      );
      setResult(null);
      setImportId(null);
      setText("");
      setFile(null);
      setPreview("");
      setMakeSubscription(false);
      await refreshHistory();
    } catch (err) {
      setError(err.message || "Unable to save the reviewed transaction. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  async function rejectCurrent() {
    if (!importId) return;
    setBusy(true);
    setError("");
    try {
      await rejectSmsImport(importId, "User rejected during SMS review");
      setNotice("SMS transaction rejected and dismissed.");
      setResult(null);
      setImportId(null);
      setEditingSavedImport(false);
      await refreshHistory();
    } catch (err) {
      setError(err.message || "Unable to reject SMS import.");
    } finally {
      setBusy(false);
    }
  }

  function reviewItem(item) {
    const extracted = typeof item.extracted_data === "string" ? JSON.parse(item.extracted_data) : item.extracted_data || item.extracted || {};
    setResult({
      duplicate: Boolean(item.duplicate || item.status === "duplicate"),
      status: item.status,
      raw_text: item.raw_text || extracted.original_sms || null,
      possible_matches: item.possible_matches || [],
      duplicate_warning: item.duplicate_warning || null,
      extracted,
    });
    setImportId(item.id || item.import_id);
    setDraft({ ...empty, ...extracted });
    setEditingSavedImport(item.status === "confirmed");
    setRenewalDateEdited(Boolean(item.status === "confirmed"));
    setMakeSubscription(false);
    setError("");
    setNotice("");
  }

  const uncertainSet = computeUncertainFields(draft);
  const recurringEvidence =
    draft.transaction_direction === "DEBIT" &&
    draft.status === "Successful" &&
    ["Subscription", "Subscription Renewal"].includes(draft.transaction_type);
  const confidenceLabel =
    draft.confidence >= 80 ? "High confidence" : draft.confidence >= 50 ? "Medium confidence" : "Low confidence";
  const rawSmsDisplay = result?.raw_text || draft.original_sms || "";
  const possibleMatches = Array.isArray(result?.possible_matches) ? result.possible_matches : [];
  const dupWarning = result?.duplicate_warning || null;

  return (
    <main className="sms-page">
      <header className="sms-heading">
        <span className="sms-heading-icon"><LuMessageSquareText /></span>
        <div>
          <h1>Import SMS</h1>
          <p>Detect Indian bank, UPI, card and subscription transactions without duplicate counting.</p>
        </div>
      </header>

      <div className="sms-privacy">
        <LuShieldCheck />
        <span>
          SMS messages are parsed deterministically first; full card/account numbers are masked cleanly, and only transactions you confirm enter your ledger.
        </span>
      </div>

      <div className="sms-layout">
        <section className="sms-card sms-import-card">
          {!result ? (
            <>
              <div className="sms-tabs" role="tablist" aria-label="SMS import method">
                <button role="tab" aria-selected={mode === "text"} className={mode === "text" ? "selected" : ""} onClick={() => { setMode("text"); setError(""); }}>
                  <LuMessageSquareText /> Paste SMS
                </button>
                <button role="tab" aria-selected={mode === "file"} className={mode === "file" ? "selected" : ""} onClick={() => { setMode("file"); setError(""); }}>
                  <LuFileText /> Upload .txt / .csv
                </button>
                <button role="tab" aria-selected={mode === "image"} className={mode === "image" ? "selected" : ""} onClick={() => { setMode("image"); setError(""); }}>
                  <LuImage /> Upload Screenshot
                </button>
              </div>

              {mode === "text" ? (
                <div className="sms-method">
                  <label htmlFor="sms-text">SMS message</label>
                  <p className="sms-help">Paste an HDFC, SBI, ICICI, Axis, Kotak, PNB, Bank of Baroda, UPI or payment gateway SMS.</p>
                  <textarea
                    id="sms-text"
                    value={text}
                    onChange={(e) => setText(e.target.value)}
                    maxLength={20000}
                    placeholder="e.g. INR 649.00 debited from HDFC Bank A/c XX1234 on 05-12-26 via UPI/412345678901/netflix@icici..."
                  />
                  <div className="sms-text-meta">
                    <span>OTP & promotional spam messages are automatically rejected.</span>
                    <span>{text.length}/20,000</span>
                  </div>
                  <button className="sms-primary" disabled={busy || !text.trim()} onClick={analyze}>
                    {busy ? "Analyzing SMS..." : "Analyze SMS"}
                  </button>
                </div>
              ) : mode === "file" ? (
                <div className="sms-method">
                  <p className="sms-upload-title">Upload an SMS export file (.txt or .csv)</p>
                  <p className="sms-help">Upload plain text (blank-line or line-separated messages) or CSV exports (up to 50 messages per file, max 2 MB).</p>
                  <input
                    ref={smsFileInputRef}
                    type="file"
                    accept=".txt,.csv,text/plain,text/csv"
                    hidden
                    onChange={(e) => selectSmsFile(e.target.files?.[0])}
                  />
                  {smsFile ? (
                    <div className="sms-file-pill">
                      <LuFileText />
                      <div>
                        <b>{smsFile.name}</b>
                        <small>{(smsFile.size / 1024).toFixed(1)} KB</small>
                      </div>
                      <button type="button" onClick={() => { setSmsFile(null); if (smsFileInputRef.current) smsFileInputRef.current.value = ""; }} aria-label="Remove file">
                        <LuX />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="sms-dropzone"
                      onClick={() => smsFileInputRef.current?.click()}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => { e.preventDefault(); selectSmsFile(e.dataTransfer.files?.[0]); }}
                    >
                      <LuUpload />
                      <b>Choose a .txt or .csv SMS file or drop it here</b>
                      <span>Plain text or CSV · Up to 2 MB</span>
                    </button>
                  )}
                  <button className="sms-primary" disabled={busy || !smsFile} onClick={analyze}>
                    {busy ? "Processing file..." : "Analyze SMS File"}
                  </button>
                </div>
              ) : (
                <div className="sms-method">
                  <p className="sms-upload-title">Upload an SMS screenshot</p>
                  <p className="sms-help">Choose a screenshot containing your transaction or subscription message.</p>
                  <input ref={inputRef} type="file" accept="image/png,image/jpeg,.jpg,.jpeg" hidden onChange={(e) => selectFile(e.target.files?.[0])} />
                  {preview ? (
                    <div className="sms-preview-wrap">
                      <img src={preview} alt="Selected SMS screenshot preview" />
                      <button type="button" onClick={() => { setFile(null); setPreview(""); if (inputRef.current) inputRef.current.value = ""; }} aria-label="Remove screenshot">
                        <LuX />
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      className="sms-dropzone"
                      onClick={() => inputRef.current?.click()}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={(e) => { e.preventDefault(); selectFile(e.dataTransfer.files?.[0]); }}
                    >
                      <LuUpload />
                      <b>Choose a screenshot or drop it here</b>
                      <span>PNG, JPG or JPEG · Up to 5 MB</span>
                    </button>
                  )}
                  <button className="sms-primary" disabled={busy || !file} onClick={analyze}>
                    {busy ? "Analyzing screenshot..." : "Analyze Screenshot"}
                  </button>
                </div>
              )}

              {busy && progressLabel && (
                <div className="sms-progress" role="status">
                  <div className="sms-progress-bar"><span /></div>
                  <small>{progressLabel}</small>
                </div>
              )}

              {error && <p className="sms-alert error" role="alert">{error}</p>}
              {notice && !result && <p className="sms-alert success" role="status">{notice}</p>}

              {batchResult?.items?.length > 0 && (
                <div className="sms-batch-results">
                  <div className="sms-batch-summary">
                    <span>Total: <b>{batchResult.summary?.total || 0}</b></span>
                    <span className="ok">Ready: <b>{batchResult.summary?.parsed || 0}</b></span>
                    <span className="warn">Needs Review: <b>{batchResult.summary?.needs_review || 0}</b></span>
                    <span className="muted">Duplicates: <b>{batchResult.summary?.duplicates || 0}</b></span>
                    <span className="err">Rejected/Failed: <b>{batchResult.summary?.failed_or_rejected || 0}</b></span>
                  </div>
                  <ul>
                    {batchResult.items.map((item) => (
                      <li key={`${item.index}-${item.import_id || "err"}`} className={item.rejected ? "rejected" : ""}>
                        <div>
                          <b>{item.rejected ? `Skipped (${item.reason})` : item.extracted?.merchant_name || "Needs Review"}</b>
                          <span>
                            {item.rejected
                              ? item.error
                              : `${item.extracted?.currency || ""} ${item.extracted?.amount ?? "—"} · ${item.extracted?.transaction_direction || "UNKNOWN"} · ${item.status?.replaceAll("_", " ")}`}
                          </span>
                        </div>
                        {!item.rejected && item.import_id && (
                          <button type="button" className="sms-mini-btn" onClick={() => reviewItem(item)}>
                            Review
                          </button>
                        )}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </>
          ) : (
            <div className="sms-review">
              <button className="sms-back" onClick={() => { setResult(null); setImportId(null); setEditingSavedImport(false); setError(""); setNotice(""); }}>
                <LuArrowLeft /> Back to import
              </button>

              <div className="sms-review-head">
                <div>
                  <h2>{editingSavedImport ? "Edit Imported SMS Record" : "Review Extracted Details"}</h2>
                  <p className="sms-help">Verify highlighted fields and cross-source matches before saving.</p>
                </div>
                <span className={`sms-status-pill ${result.status === "needs_review" || uncertainSet.size > 0 ? "needs-review" : "ready"}`}>
                  {result.status === "needs_review" || uncertainSet.size > 0 ? "NEEDS_REVIEW" : "READY"}
                </span>
              </div>

              {dupWarning && (
                <div className="sms-alert warning sms-banner">
                  <LuTriangleAlert />
                  <span><b>Duplicate / Match Warning:</b> {dupWarning.message}</span>
                </div>
              )}

              {possibleMatches.length > 0 && (
                <div className="sms-matches-box">
                  <b><LuLink2 /> Possible Gmail / Existing Matches ({possibleMatches.length})</b>
                  <ul>
                    {possibleMatches.map((m, idx) => (
                      <li key={idx}>
                        <span>
                          <b>{m.service_name}</b> ({m.source?.toUpperCase()}) · {m.currency} {Number(m.amount).toFixed(2)} · {m.confidence}% match ({m.match_level})
                        </span>
                        <small>{Array.isArray(m.reasons) ? m.reasons.slice(0, 2).join(" ") : ""}</small>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="sms-confidence">
                <span className={`confidence-dot ${draft.confidence >= 80 ? "high" : draft.confidence >= 50 ? "medium" : "low"}`} />
                <b>{confidenceLabel}</b>
                <small className="sms-method-chip">{draft.parsing_method || "deterministic"}</small>
                <span>{draft.confidence}%</span>
              </div>

              {uncertainSet.size > 0 && (
                <p className="sms-alert warning">
                  Uncertain fields highlighted below ({[...uncertainSet].map((f) => f.replaceAll("_", " ")).join(", ")}). Please verify before confirming.
                </p>
              )}

              {rawSmsDisplay && (
                <div className="sms-original-box">
                  <b>Original SMS (for verification)</b>
                  <p>{rawSmsDisplay}</p>
                </div>
              )}

              <div className="sms-fields">
                {fields.map(([key, label, control]) => {
                  const isUncertain = uncertainSet.has(key);
                  return (
                    <label key={key} className={`sms-field ${isUncertain ? "uncertain" : ""}`}>
                      <span>
                        {label}
                        {isUncertain && <em className="sms-uncertain-tag">Uncertain</em>}
                      </span>
                      {Array.isArray(control) ? (
                        <select
                          value={draft[key] || "Unknown"}
                          onChange={(e) => {
                            if (key === "billing_cycle") setRenewalDateEdited(false);
                            setDraft({ ...draft, [key]: e.target.value });
                          }}
                        >
                          {control.map((item) => <option key={item} value={item}>{item}</option>)}
                        </select>
                      ) : control === "textarea" ? (
                        <textarea
                          rows={3}
                          value={draft[key] ?? ""}
                          onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                        />
                      ) : (
                        <input
                          type={control}
                          min={control === "number" ? "0.01" : undefined}
                          step={control === "number" ? "0.01" : undefined}
                          value={key === "next_renewal_date" ? (draft[key] || autoRenewalDate || "") : (draft[key] ?? "")}
                          onChange={(e) => {
                            if (key === "next_renewal_date") {
                              setRenewalDateEdited(true);
                            }
                            setDraft({ ...draft, [key]: e.target.value });
                          }}
                        />
                      )}
                    </label>
                  );
                })}
              </div>

              <div className="sms-source"><LuCheck /> Source: SMS ({draft.bank_name || draft.payment_method || "Parsed Message"})</div>
              {draft.evidence?.length > 0 && (
                <div className="sms-evidence">
                  <b>Evidence found in the message</b>
                  <ul>{draft.evidence.map((item, i) => <li key={i}>{item}</li>)}</ul>
                </div>
              )}

              {recurringEvidence && (
                <label className="sms-sub-choice">
                  <input type="checkbox" checked={makeSubscription} onChange={(e) => setMakeSubscription(e.target.checked)} />
                  <span className="sms-sub-choice-copy">
                    <b>Also add this confirmed recurring service to Subscriptions</b>
                    <small>
                      Choose a billing cycle above; next renewal calculates automatically
                      {autoRenewalDate ? ` (${autoRenewalDate})` : draft.next_renewal_date ? ` (${draft.next_renewal_date})` : ""}.
                    </small>
                  </span>
                </label>
              )}

              {error && <p className="sms-alert error" role="alert">{error}</p>}
              {notice && <p className="sms-alert success" role="status">{notice}</p>}

              <div className="sms-review-actions">
                {!editingSavedImport && (
                  <button type="button" className="sms-danger" disabled={busy} onClick={rejectCurrent}>
                    Reject
                  </button>
                )}
                <button
                  type="button"
                  className="sms-secondary"
                  disabled={busy}
                  onClick={() => { setResult(null); setImportId(null); setEditingSavedImport(false); setNotice(""); }}
                >
                  Cancel
                </button>
                <button type="button" className="sms-primary" disabled={busy} onClick={save}>
                  {busy ? "Saving..." : editingSavedImport ? "Save Changes" : "Confirm & Save"}
                </button>
              </div>
            </div>
          )}
        </section>

        <aside className="sms-card sms-history">
          <div className="sms-history-head">
            <div>
              <h2>Import history</h2>
              <p>Successful, review & duplicate imports</p>
            </div>
            <span>{history.length}</span>
          </div>

          {historySummary && (
            <div className="sms-history-stats">
              <span className="ok">Saved: {historySummary.confirmed || 0}</span>
              <span className="warn">Review: {(historySummary.needs_review || 0) + (historySummary.awaiting_review || 0)}</span>
              <span className="muted">Dup: {historySummary.duplicate || 0}</span>
              <span className="err">Rejected: {historySummary.rejected || 0}</span>
            </div>
          )}

          {history.length ? (
            <ul>
              {history.map((item) => {
                const d = typeof item.extracted_data === "string" ? JSON.parse(item.extracted_data) : item.extracted_data;
                const canReview = ["awaiting_review", "needs_review"].includes(item.status);
                return (
                  <li key={item.id}>
                    <div>
                      <b>{d?.merchant_name || "Unidentified transaction"}</b>
                      <span>
                        {d?.currency || ""} {d?.amount ?? "—"} · {d?.transaction_direction || d?.status || "Unknown"}
                      </span>
                    </div>
                    <div className="sms-history-actions">
                      <small className={`status-${item.status}`}>{item.status.replaceAll("_", " ")}</small>
                      {(item.status === "confirmed" || canReview) && (
                        <button type="button" onClick={() => reviewItem(item)}>
                          {canReview ? "Review" : "Edit"}
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <div className="sms-history-empty">
              <LuMessageSquareText />
              <p>Your analyzed SMS imports will appear here.</p>
            </div>
          )}
        </aside>

        <p className="sms-privacy-foot">
          Deterministic Indian bank & UPI parsing runs locally on the SubSense backend. Screenshots use Gemini Vision only when uploaded.
        </p>
      </div>
    </main>
  );
}
