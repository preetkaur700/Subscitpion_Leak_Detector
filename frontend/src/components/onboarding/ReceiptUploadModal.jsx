// frontend/src/components/onboarding/ReceiptUploadModal.jsx
import { useState, useRef } from "react";
import {
  FaTimes,
  FaFileInvoiceDollar,
  FaFileUpload,
  FaCheckCircle,
  FaSpinner,
  FaExclamationTriangle,
  FaCalendarAlt,
  FaTag,
  FaCoins,
  FaRedo,
  FaArrowRight,
  FaInfoCircle,
} from "react-icons/fa";
import { uploadReceipt, saveReceipt } from "../../services/receiptApi";
import { todayLocalYmd } from "../../utils/dateFormat";

const CATEGORIES = [
  "Entertainment",
  "Software",
  "Productivity",
  "Utilities",
  "Cloud",
  "Fitness",
  "Education",
  "Food & Grocery",
  "Other",
];

const BILLING_CYCLES = [
  { value: "monthly", label: "Monthly" },
  { value: "yearly", label: "Yearly" },
  { value: "quarterly", label: "Quarterly" },
  { value: "weekly", label: "Weekly" },
];

const CURRENCIES = ["INR", "USD", "EUR", "GBP"];

export default function ReceiptUploadModal({ isOpen, onClose, onSaved }) {
  const [step, setStep] = useState("upload"); // "upload" | "analyzing" | "review" | "success"
  const [selectedFile, setSelectedFile] = useState(null);
  const [dragActive, setDragActive] = useState(false);
  const [error, setError] = useState(null);
  const [warning, setWarning] = useState(null);
  const [saving, setSaving] = useState(false);
  const [receiptId, setReceiptId] = useState(null);
  const [successData, setSuccessData] = useState(null);

  // Editable Review Form Fields
  const [serviceName, setServiceName] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState("INR");
  const [paymentDate, setPaymentDate] = useState(() => todayLocalYmd());
  const [isSubscription, setIsSubscription] = useState(true);
  const [billingCycle, setBillingCycle] = useState("monthly");
  const [nextBillingDate, setNextBillingDate] = useState("");
  const [category, setCategory] = useState("Software");
  const [invoiceReference, setInvoiceReference] = useState("");
  const [saveAs, setSaveAs] = useState("both"); // "both" | "subscription" | "payment"
  const [extractionConfidence, setExtractionConfidence] = useState(null);

  const fileInputRef = useRef(null);

  if (!isOpen) return null;

  function resetState() {
    setStep("upload");
    setSelectedFile(null);
    setError(null);
    setWarning(null);
    setSaving(false);
    setReceiptId(null);
    setSuccessData(null);
    setServiceName("");
    setAmount("");
    setCurrency("INR");
    setPaymentDate(todayLocalYmd());
    setIsSubscription(true);
    setBillingCycle("monthly");
    setNextBillingDate("");
    setCategory("Software");
    setInvoiceReference("");
    setSaveAs("both");
    setExtractionConfidence(null);
  }

  function handleClose() {
    resetState();
    onClose();
  }

  // Handle Drag events
  function handleDrag(e) {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === "dragenter" || e.type === "dragover") {
      setDragActive(true);
    } else if (e.type === "dragleave") {
      setDragActive(false);
    }
  }

  function handleDrop(e) {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);
    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      handleFileSelected(e.dataTransfer.files[0]);
    }
  }

  function handleFileSelected(file) {
    setError(null);
    const allowed = [
      "application/pdf",
      "image/jpeg",
      "image/jpg",
      "image/png",
      "image/webp",
    ];
    if (!allowed.includes(file.type.toLowerCase())) {
      setError("Please select a PDF, JPG, JPEG, or PNG file.");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError("File exceeds 5MB size limit. Please upload a smaller document.");
      return;
    }
    setSelectedFile(file);
  }

  // Process and Analyze Uploaded File
  async function handleAnalyze() {
    if (!selectedFile) return;

    setStep("analyzing");
    setError(null);
    setWarning(null);

    try {
      const result = await uploadReceipt(selectedFile);
      setReceiptId(result.receipt_id);

      if (result.is_duplicate) {
        setWarning(
          `Notice: An identical receipt was uploaded previously (${result.duplicate_details?.merchant_name || "Invoice"}). You can still review and save to update your records.`
        );
      }

      const ext = result.extracted || {};
      setServiceName(ext.merchant_name || "");
      setAmount(ext.amount !== null && ext.amount !== undefined ? String(ext.amount) : "");
      setCurrency(ext.currency || "INR");
      if (ext.payment_date) setPaymentDate(ext.payment_date);
      if (ext.invoice_reference) setInvoiceReference(ext.invoice_reference);
      if (ext.category) setCategory(ext.category);

      const isSub = Boolean(ext.is_subscription);
      setIsSubscription(isSub);
      setSaveAs(isSub ? "both" : "payment");
      if (ext.billing_cycle) setBillingCycle(ext.billing_cycle);
      if (ext.next_renewal_date) setNextBillingDate(ext.next_renewal_date);

      setExtractionConfidence(result.confidence || 75);
      setStep("review");
    } catch (err) {
      setError(err.message || "Failed to analyze receipt. You can still enter details manually.");
      setStep("upload");
    }
  }

  // Save reviewed details
  async function handleSave(e) {
    e.preventDefault();
    if (!serviceName.trim()) {
      setError("Please enter a service or merchant name.");
      return;
    }
    const numAmount = parseFloat(amount);
    if (isNaN(numAmount) || numAmount <= 0) {
      setError("Please enter a valid positive payment amount.");
      return;
    }

    setSaving(true);
    setError(null);

    try {
      const payload = {
        save_as: saveAs,
        service_name: serviceName.trim(),
        amount: numAmount,
        currency,
        payment_date: paymentDate || null,
        is_subscription: isSubscription,
        billing_cycle: isSubscription ? billingCycle : null,
        next_billing_date: isSubscription && nextBillingDate ? nextBillingDate : null,
        category,
        invoice_reference: invoiceReference.trim() || null,
        payment_type: isSubscription ? "subscription" : "payment",
      };

      const result = await saveReceipt(receiptId, payload);
      setSuccessData(result);
      setStep("success");
      if (onSaved) {
        onSaved(result);
      }
    } catch (err) {
      setError(err.message || "Failed to save receipt records.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="payment-modal-backdrop" onMouseDown={handleClose}>
      <section
        className="payment-modal receipt-upload-modal"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="receipt-modal-title"
        style={{ maxWidth: "620px" }}
      >
        <button className="modal-close" onClick={handleClose} aria-label="Close modal">
          <FaTimes />
        </button>

        {/* Modal Header */}
        <div className="modal-title-wrap">
          <div className="modal-title-icon" style={{ background: "var(--theme-light-blue, #F3E8FF)", color: "var(--theme-primary, #7C3AED)" }}>
            <FaFileInvoiceDollar />
          </div>
          <div>
            <h2 id="receipt-modal-title">
              {step === "review" ? "Review & Confirm Receipt" : step === "success" ? "Receipt Saved" : "Upload Invoice or Receipt"}
            </h2>
            <p className="modal-subtitle">
              {step === "review"
                ? "Verify the extracted details. You can edit any field before saving."
                : step === "success"
                ? "Your records have been updated successfully."
                : "Upload subscription invoices or payment receipts to detect recurring charges."}
            </p>
          </div>
        </div>

        {/* Error Banner */}
        {error && (
          <div className="auth-alert error" style={{ margin: "14px 0", fontSize: "13px" }}>
            <FaExclamationTriangle style={{ flexShrink: 0 }} />
            <span>{error}</span>
          </div>
        )}

        {/* Warning Banner */}
        {warning && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "8px",
              padding: "10px 14px",
              background: "var(--theme-light-orange, #FFFBEB)",
              border: "1px solid rgba(217, 119, 6, 0.3)",
              color: "var(--theme-warning, #D97706)",
              borderRadius: "8px",
              fontSize: "12.5px",
              margin: "12px 0",
            }}
          >
            <FaInfoCircle style={{ flexShrink: 0 }} />
            <span>{warning}</span>
          </div>
        )}

        {/* ============================================================== */}
        {/* STEP 1: UPLOAD STATE */}
        {/* ============================================================== */}
        {step === "upload" && (
          <div style={{ marginTop: "14px" }}>
            <div
              className={`receipt-dropzone ${dragActive ? "drag-active" : ""}`}
              onDragEnter={handleDrag}
              onDragLeave={handleDrag}
              onDragOver={handleDrag}
              onDrop={handleDrop}
              onClick={() => fileInputRef.current?.click()}
              style={{
                border: dragActive
                  ? "2px dashed var(--theme-primary, #7C3AED)"
                  : "2px dashed var(--theme-border-strong, #CBD5E1)",
                borderRadius: "14px",
                padding: "32px 20px",
                textAlign: "center",
                background: dragActive
                  ? "var(--theme-light-blue, #F3E8FF)"
                  : "var(--theme-surface-muted, #F8FAFC)",
                cursor: "pointer",
                transition: "all 0.2s ease",
              }}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,.jpg,.jpeg,.png,.webp"
                style={{ display: "none" }}
                onChange={(e) => {
                  if (e.target.files && e.target.files[0]) {
                    handleFileSelected(e.target.files[0]);
                  }
                }}
              />

              <div
                style={{
                  width: "52px",
                  height: "52px",
                  borderRadius: "50%",
                  background: "var(--theme-light-blue, #F3E8FF)",
                  color: "var(--theme-primary, #7C3AED)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  fontSize: "22px",
                  margin: "0 auto 14px",
                }}
              >
                <FaFileUpload />
              </div>

              {selectedFile ? (
                <div>
                  <div style={{ fontSize: "15px", fontWeight: 600, color: "var(--theme-text, #171329)" }}>{selectedFile.name}</div>
                  <div style={{ fontSize: "12.5px", color: "var(--theme-muted, #8B8498)", marginTop: "4px" }}>
                    {(selectedFile.size / 1024).toFixed(1)} KB — Click to change file
                  </div>
                </div>
              ) : (
                <div>
                  <div style={{ fontSize: "15px", fontWeight: 600, color: "var(--theme-text, #171329)" }}>
                    Click to select or drag & drop invoice
                  </div>
                  <div style={{ fontSize: "12.5px", color: "var(--theme-muted, #8B8498)", marginTop: "6px" }}>
                    Supports PDF, JPG, JPEG, or PNG (up to 5MB)
                  </div>
                </div>
              )}
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", gap: "10px", marginTop: "20px" }}>
              <button type="button" className="btn-cancel" onClick={handleClose}>
                Cancel
              </button>
              <button
                type="button"
                id="receipt-analyze-btn"
                className="btn-submit"
                disabled={!selectedFile}
                onClick={handleAnalyze}
                style={{ minWidth: "150px" }}
              >
                <FaFileInvoiceDollar />
                <span>Analyze Receipt</span>
              </button>
            </div>
          </div>
        )}

        {/* ============================================================== */}
        {/* STEP 2: ANALYZING STATE */}
        {/* ============================================================== */}
        {step === "analyzing" && (
          <div style={{ textAlign: "center", padding: "40px 20px" }}>
            <div
              style={{
                width: "44px",
                height: "44px",
                border: "3px solid var(--theme-light-blue, #F3E8FF)",
                borderTopColor: "var(--theme-primary, #7C3AED)",
                borderRadius: "50%",
                margin: "0 auto 16px",
                animation: "spin 0.8s linear infinite",
              }}
            />
            <h3 style={{ fontSize: "16px", color: "var(--theme-text, #171329)", marginBottom: "8px" }}>Scanning Document...</h3>
            <p style={{ fontSize: "13px", color: "var(--theme-muted, #8B8498)", maxWidth: "380px", margin: "0 auto" }}>
              Extracting merchant name, amount, payment dates, and subscription frequency...
            </p>
          </div>
        )}

        {/* ============================================================== */}
        {/* STEP 3: REVIEW & EDIT FORM */}
        {/* ============================================================== */}
        {step === "review" && (
          <form onSubmit={handleSave} className="add-sub-form" style={{ marginTop: "12px" }}>
            {/* Extraction Confidence Badge */}
            {extractionConfidence !== null && (
              <div
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "6px",
                  padding: "4px 10px",
                  background: extractionConfidence >= 80 ? "var(--theme-light-green, #ECFDF5)" : "var(--theme-light-orange, #FFFBEB)",
                  color: extractionConfidence >= 80 ? "var(--theme-success, #16A34A)" : "var(--theme-warning, #D97706)",
                  borderRadius: "12px",
                  fontSize: "12px",
                  fontWeight: 600,
                  marginBottom: "12px",
                }}
              >
                <FaCheckCircle style={{ fontSize: "11px" }} />
                <span>AI Confidence: {extractionConfidence}% — Please verify details</span>
              </div>
            )}

            {/* Merchant Name */}
            <div className="form-group">
              <label htmlFor="receipt-service-name">Service / Merchant Name *</label>
              <input
                id="receipt-service-name"
                type="text"
                value={serviceName}
                placeholder="e.g. Netflix, Spotify, AWS, GitHub"
                onChange={(e) => setServiceName(e.target.value)}
                required
              />
            </div>

            {/* Amount & Currency */}
            <div className="form-row">
              <div className="form-group flex-2">
                <label htmlFor="receipt-amount">Amount *</label>
                <input
                  id="receipt-amount"
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={amount}
                  placeholder="499.00"
                  onChange={(e) => setAmount(e.target.value)}
                  required
                />
              </div>

              <div className="form-group flex-1">
                <label htmlFor="receipt-currency">Currency</label>
                <select id="receipt-currency" value={currency} onChange={(e) => setCurrency(e.target.value)}>
                  {CURRENCIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* Payment Date & Reference */}
            <div className="form-row">
              <div className="form-group flex-1">
                <label htmlFor="receipt-payment-date">Payment Date</label>
                <input
                  id="receipt-payment-date"
                  type="date"
                  value={paymentDate}
                  onChange={(e) => setPaymentDate(e.target.value)}
                />
              </div>

              <div className="form-group flex-1">
                <label htmlFor="receipt-invoice-ref">Invoice / Reference #</label>
                <input
                  id="receipt-invoice-ref"
                  type="text"
                  placeholder="e.g. INV-2026-9901"
                  value={invoiceReference}
                  onChange={(e) => setInvoiceReference(e.target.value)}
                />
              </div>
            </div>

            {/* Recurring Subscription Toggle */}
            <div
              style={{
                background: "var(--theme-surface-muted, #F8FAFC)",
                border: "1px solid var(--theme-border, #E9DDFB)",
                borderRadius: "10px",
                padding: "12px 14px",
                margin: "4px 0 14px",
              }}
            >
              <label
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "10px",
                  cursor: "pointer",
                  fontSize: "13.5px",
                  fontWeight: 600,
                  color: "var(--theme-text, #171329)",
                  marginBottom: isSubscription ? "10px" : "0",
                }}
              >
                <input
                  type="checkbox"
                  checked={isSubscription}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setIsSubscription(checked);
                    if (!checked && saveAs !== "payment") {
                      setSaveAs("payment");
                    } else if (checked && saveAs === "payment") {
                      setSaveAs("both");
                    }
                  }}
                  style={{ width: "16px", height: "16px", accentColor: "var(--theme-primary, #7C3AED)" }}
                />
                <span>Track as Recurring Subscription</span>
              </label>

              {isSubscription && (
                <div className="form-row" style={{ marginTop: "10px" }}>
                  <div className="form-group flex-1">
                    <label htmlFor="receipt-billing-cycle">Billing Frequency</label>
                    <select
                      id="receipt-billing-cycle"
                      value={billingCycle}
                      onChange={(e) => setBillingCycle(e.target.value)}
                    >
                      {BILLING_CYCLES.map((b) => (
                        <option key={b.value} value={b.value}>
                          {b.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="form-group flex-1">
                    <label htmlFor="receipt-next-date">Next Renewal Date (Optional)</label>
                    <input
                      id="receipt-next-date"
                      type="date"
                      value={nextBillingDate}
                      onChange={(e) => setNextBillingDate(e.target.value)}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Category */}
            <div className="form-group">
              <label htmlFor="receipt-category">Category</label>
              <select id="receipt-category" value={category} onChange={(e) => setCategory(e.target.value)}>
                {CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            {/* How to Save Options */}
            <div style={{ margin: "14px 0" }}>
              <label style={{ fontSize: "13px", fontWeight: 600, color: "var(--theme-muted, #8B8498)", display: "block", marginBottom: "8px" }}>
                Save As:
              </label>
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "8px" }}>
                <button
                  type="button"
                  className={`save-choice-btn ${saveAs === "both" ? "active" : ""}`}
                  onClick={() => {
                    setSaveAs("both");
                    setIsSubscription(true);
                  }}
                  style={{
                    padding: "10px 8px",
                    borderRadius: "8px",
                    border: saveAs === "both" ? "1px solid var(--theme-primary, #7C3AED)" : "1px solid var(--theme-border, #E9DDFB)",
                    background: saveAs === "both" ? "var(--theme-light-blue, #F3E8FF)" : "var(--theme-surface-muted, #F8FAFC)",
                    color: saveAs === "both" ? "var(--theme-primary, #7C3AED)" : "var(--theme-text-body, #625B71)",
                    fontSize: "12px",
                    cursor: "pointer",
                    textAlign: "center",
                    fontWeight: 600,
                  }}
                >
                  Both (Sub + Payment)
                </button>

                <button
                  type="button"
                  className={`save-choice-btn ${saveAs === "subscription" ? "active" : ""}`}
                  onClick={() => {
                    setSaveAs("subscription");
                    setIsSubscription(true);
                  }}
                  style={{
                    padding: "10px 8px",
                    borderRadius: "8px",
                    border: saveAs === "subscription" ? "1px solid var(--theme-primary, #7C3AED)" : "1px solid var(--theme-border, #E9DDFB)",
                    background: saveAs === "subscription" ? "var(--theme-light-blue, #F3E8FF)" : "var(--theme-surface-muted, #F8FAFC)",
                    color: saveAs === "subscription" ? "var(--theme-primary, #7C3AED)" : "var(--theme-text-body, #625B71)",
                    fontSize: "12px",
                    cursor: "pointer",
                    textAlign: "center",
                    fontWeight: 600,
                  }}
                >
                  Subscription Only
                </button>

                <button
                  type="button"
                  className={`save-choice-btn ${saveAs === "payment" ? "active" : ""}`}
                  onClick={() => {
                    setSaveAs("payment");
                    setIsSubscription(false);
                  }}
                  style={{
                    padding: "10px 8px",
                    borderRadius: "8px",
                    border: saveAs === "payment" ? "1px solid var(--theme-primary, #7C3AED)" : "1px solid var(--theme-border, #E9DDFB)",
                    background: saveAs === "payment" ? "var(--theme-light-blue, #F3E8FF)" : "var(--theme-surface-muted, #F8FAFC)",
                    color: saveAs === "payment" ? "var(--theme-primary, #7C3AED)" : "var(--theme-text-body, #625B71)",
                    fontSize: "12px",
                    cursor: "pointer",
                    textAlign: "center",
                    fontWeight: 600,
                  }}
                >
                  Payment Only
                </button>
              </div>
            </div>

            {/* Modal Actions */}
            <div className="modal-form-actions" style={{ marginTop: "20px" }}>
              <button type="button" className="btn-cancel" onClick={() => setStep("upload")} disabled={saving}>
                <FaRedo /> Change File
              </button>
              <button type="submit" id="receipt-save-btn" className="btn-submit" disabled={saving}>
                {saving ? (
                  <>
                    <FaSpinner className="spin-icon" /> Saving...
                  </>
                ) : (
                  <>
                    <FaCheckCircle /> Save & Add to Tracker
                  </>
                )}
              </button>
            </div>
          </form>
        )}

        {/* ============================================================== */}
        {/* STEP 4: SUCCESS STATE */}
        {/* ============================================================== */}
        {step === "success" && (
          <div style={{ textAlign: "center", padding: "30px 10px" }}>
            <div
              style={{
                width: "56px",
                height: "56px",
                borderRadius: "50%",
                background: "var(--theme-light-green, #ECFDF5)",
                color: "var(--theme-success, #16A34A)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: "26px",
                margin: "0 auto 16px",
              }}
            >
              <FaCheckCircle />
            </div>

            <h3 style={{ fontSize: "18px", color: "var(--theme-text, #171329)", marginBottom: "8px" }}>Receipt Saved Successfully!</h3>
            <p style={{ fontSize: "13.5px", color: "var(--theme-muted, #8B8498)", marginBottom: "20px" }}>
              {successData?.message || "Your subscription records have been added to your tracker."}
            </p>

            <button
              type="button"
              className="btn-submit"
              onClick={handleClose}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: "8px",
                background: "linear-gradient(135deg, #7C3AED 0%, #9333EA 100%)",
                color: "#FFFFFF",
                padding: "12px 24px",
                fontWeight: 600,
                border: "none",
                borderRadius: "10px",
                cursor: "pointer",
              }}
            >
              <span>Continue</span>
              <FaArrowRight />
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
