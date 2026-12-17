import { useEffect, useState } from "react";
import { LuExternalLink, LuX, LuPencil, LuCircleCheck } from "react-icons/lu";
import SourceBadge from "./SourceBadge";
import { confirmPotentialRecurringSubscription } from "../../services/subscriptionService";
import { formatCurrency, normalizeCurrency } from "../../utils/currency";
import { useCurrency } from "../../context/CurrencyContext";
import {
  getOriginalGmailUrl,
  openGmailSafely,
  isMobileOrSmallScreen,
} from "../../utils/gmailUrlHelper";

export { getOriginalGmailUrl, isMobileOrSmallScreen };

function formatShortDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Not detected"
    : date.toLocaleDateString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        timeZone: "Asia/Kolkata",
      });
}

function formatFullDateTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? "Not detected"
    : date.toLocaleString("en-IN", {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "Asia/Kolkata",
      });
}

function formatBillingCycleLabel(payment) {
  const isSubscription =
    payment.category === "SUBSCRIPTION" || payment.payment_type === "subscription";
  if (!isSubscription) return "One-off payment";
  if (payment.billing_cycle && payment.billing_cycle !== "unknown") {
    const label = String(payment.billing_cycle);
    return label.charAt(0).toUpperCase() + label.slice(1);
  }
  return "Recurring";
}

export default function PaymentTable({ payments, allPayments, onIgnore, onUpdate, onConfirmSubscription, gmailEmail }) {
  const { baseCurrency, format, convert } = useCurrency();
  const [selected, setSelected] = useState(null);

  return (
    <>
      <div className="table-card payment-table-card">
        <div className="payment-table-header">
          <h2>Payment History</h2>
        </div>

        <div className="payment-table-scroll">
          <table>
            <thead>
              <tr>
                <th>Service</th>
                <th>Amount</th>
                <th>Type</th>
                <th>Date</th>
                <th className="payment-actions-col">Actions</th>
              </tr>
            </thead>
            <tbody>
              {payments.map((payment) => {
                const origCurr = payment.currency || baseCurrency;
                const isDifferentCurrency = origCurr !== baseCurrency;
                const isServerConvertedForBase =
                  payment.is_converted &&
                  payment.base_currency === baseCurrency &&
                  payment.converted_amount !== null &&
                  payment.converted_amount !== undefined;
                const convertedVal = isServerConvertedForBase
                  ? payment.converted_amount
                  : isDifferentCurrency && convert
                  ? convert(payment.amount, origCurr)
                  : null;
                const hasConversion =
                  isDifferentCurrency && convertedVal !== null && !isNaN(convertedVal);
                const payStatus = String(payment.payment_status || "completed").toLowerCase();
                const isFailed = payStatus === "failed";
                const isPending = payStatus === "pending";
                const isRefundOrCredit =
                  !isFailed &&
                  !isPending &&
                  (String(payment.transaction_direction || "").toUpperCase() === "CREDIT" ||
                    ["refunded", "credit"].includes(payStatus) ||
                    ["REFUND", "REFUNDED", "CREDIT"].includes(String(payment.category || "").toUpperCase()));
                const isSubscription =
                  !isFailed &&
                  !isPending &&
                  !isRefundOrCredit &&
                  (payment.category === "SUBSCRIPTION" ||
                  payment.payment_type === "subscription");
                const isPotentialRecurring =
                  !isFailed &&
                  !isPending &&
                  !isRefundOrCredit &&
                  !isSubscription &&
                  Boolean(
                    payment.is_potential_recurring ||
                      payment.recurring_classification === "POTENTIAL_RECURRING" ||
                      payment.metadata?.recurring_classification === "POTENTIAL_RECURRING"
                  );
                const paymentRail = payment.payment_rail || payment.metadata?.payment_rail || null;
                const upiRef =
                  payment.upi_reference ||
                  payment.metadata?.upi_reference ||
                  (payment.is_bank_transaction ? payment.payment_id : null);
                const upiVpa = payment.upi_vpa || payment.metadata?.upi_vpa || null;
                const cycleText = payment.potential_recurring_cycle || payment.billing_cycle;
                const occCount = payment.potential_recurring_occurrences;

                return (
                  <tr
                    key={payment.id}
                    className="payment-row"
                    onClick={() => setSelected(payment)}
                  >
                    <td data-label="Service">
                      <span className="payment-service-identity">
                        <span className="payment-service-mark" aria-hidden="true">{String(payment.service_name || "P").trim().charAt(0).toUpperCase()}</span>
                        <b className="payment-service-name">{payment.service_name}</b>
                      </span>
                      {isDifferentCurrency && (
                        <small>{normalizeCurrency(payment.currency)}</small>
                      )}
                      {(payment.source === "BANK_SANDBOX" || payment.source === "BANK_STATEMENT" || paymentRail || upiRef || upiVpa) && (
                        <div className="payment-meta-badges">
                          {(payment.source === "BANK_SANDBOX" || payment.source === "BANK_STATEMENT") && (
                            <SourceBadge source={payment.source} size="sm" />
                          )}
                          {paymentRail && (
                            <span
                              className={`payment-rail-tag ${
                                String(paymentRail).toUpperCase() === "UPI" ? "rail-upi" : ""
                              }`}
                            >
                              {paymentRail}
                            </span>
                          )}
                          {(payment.bank_name || payment.metadata?.bank_name) && (
                            <span className="payment-ref-chip">
                              {payment.bank_name || payment.metadata?.bank_name}
                            </span>
                          )}
                          {(upiRef || upiVpa) && (
                            <span className="payment-ref-chip" title={upiVpa ? `${upiRef || ""} (${upiVpa})` : upiRef}>
                              {upiRef ? `Ref: ${upiRef}` : upiVpa}
                            </span>
                          )}
                          {(payment.merchant_needs_review || payment.needs_review) && (
                            <span className="bank-review-badge">Needs Review</span>
                          )}
                          {payment.is_bank_transaction && payment.confidence !== undefined && payment.confidence !== null && (
                            <span className="payment-ref-chip">Confidence: {Math.round(payment.confidence)}%</span>
                          )}
                        </div>
                      )}
                    </td>

                    <td data-label="Amount">
                      <strong>{format(payment.amount, payment.currency)}</strong>
                      {hasConversion && (
                        <div
                          className={`fx-converted-pill ${
                            payment.rate_type === "manual" ? "manual" : ""
                          }`}
                          title={
                            payment.fx_rate
                              ? `Converted at rate 1 ${payment.currency} = ${payment.fx_rate} ${baseCurrency}`
                              : `Converted to ${baseCurrency}`
                          }
                        >
                          ≈ {format(convertedVal, baseCurrency)}
                        </div>
                      )}
                      {payment.unusual_amount && (
                        <small className="amount-warning">Unusual amount</small>
                      )}
                      {payment.price_change > 0 && (
                        <small className="price-change">
                          +{format(payment.price_change, payment.currency)} price increase
                        </small>
                      )}
                    </td>

                    <td data-label="Type">
                      {isFailed ? (
                        <span className="payment-type" style={{ background: "#FEE2E2", color: "#DC2626" }}>
                          Failed
                        </span>
                      ) : isPending ? (
                        <span className="payment-type" style={{ background: "#FEF3C7", color: "#D97706" }}>
                          Pending
                        </span>
                      ) : isRefundOrCredit ? (
                        <span className="payment-type" style={{ background: "#DCFCE7", color: "#15803D" }}>
                          {String(payment.category || "").toUpperCase().includes("REFUND") || payment.payment_status === "refunded"
                            ? "Refund"
                            : "Credit"}
                        </span>
                      ) : isPotentialRecurring ? (
                        <span
                          className="payment-type potential-recurring"
                          title="Potential recurring pattern detected from completed transactions — not automatically confirmed as an active subscription"
                        >
                          Potential Recurring
                        </span>
                      ) : isSubscription ? (
                        <span className="payment-type recurring">Subscription</span>
                      ) : (
                        <span className="payment-type standard-payment">Payment</span>
                      )}
                      <small>
                        {isFailed || isPending || isRefundOrCredit ? (
                          "Excluded from spending"
                        ) : (
                          <>
                            <span className="payment-status-inline">Completed</span>
                            {" · "}
                            {isPotentialRecurring
                              ? `${
                                  cycleText && cycleText !== "unknown"
                                    ? cycleText.charAt(0).toUpperCase() + cycleText.slice(1)
                                    : "Recurring pattern"
                                }${occCount ? ` (${occCount} txns)` : ""}`
                              : formatBillingCycleLabel(payment)}
                          </>
                        )}
                      </small>
                    </td>

                    <td data-label="Date">
                      <span className="payment-date-text">
                        {formatShortDate(payment.payment_date || payment.created_at)}
                      </span>
                    </td>

                    <td data-label="Actions" className="payment-actions-cell">
                      <button
                        type="button"
                        className="payment-view-btn"
                        onClick={(event) => {
                          event.stopPropagation();
                          setSelected(payment);
                        }}
                      >
                        View Details
                      </button>
                    </td>
                  </tr>
                );
              })}

              {!payments.length && (
                <tr className="payment-empty-row">
                  <td className="empty-payments" colSpan="5">
                    No payments match your current filters.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {selected && (
        <PaymentModal
          payment={selected}
          allPayments={allPayments || payments}
          gmailEmail={gmailEmail}
          onClose={() => setSelected(null)}
          onSave={async (updates) => { await onUpdate?.(selected.id, updates); setSelected((current) => ({ ...current, ...updates, metadata: { ...(current.metadata || {}), notes: updates.notes ?? current.metadata?.notes } })); }}
          onConfirmSubscription={async () => { await onConfirmSubscription?.(); }}
          onIgnore={() => {
            onIgnore(selected);
            setSelected(null);
          }}
        />
      )}
    </>
  );
}

function PaymentModal({ payment, allPayments = [], gmailEmail, onClose, onIgnore, onSave, onConfirmSubscription }) {
  const [editing, setEditing] = useState(false);
  const [confirmingSub, setConfirmingSub] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [form, setForm] = useState(() => ({
    service_name: payment.service_name || "", amount: payment.amount ?? "", currency: payment.currency || "INR",
    payment_date: String(payment.payment_date || payment.created_at || "").slice(0, 10),
    payment_type: payment.payment_type || "payment", payment_status: payment.payment_status || "completed",
    billing_cycle: String(payment.billing_cycle || "monthly").toLowerCase(), next_billing_date: String(payment.next_billing_date || "").slice(0, 10), notes: payment.metadata?.notes || "",
  }));
  const [confirmForm, setConfirmForm] = useState(() => ({
    service_name: payment.service_name || "",
    amount: payment.amount ?? "",
    currency: normalizeCurrency(payment.currency || "INR"),
    billing_cycle: String(payment.potential_recurring_cycle || payment.billing_cycle || "monthly").toLowerCase() === "unknown"
      ? "monthly"
      : String(payment.potential_recurring_cycle || payment.billing_cycle || "monthly").toLowerCase(),
    next_billing_date: "",
    category: payment.spending_category || "Subscription",
  }));
  const { baseCurrency, format, convert } = useCurrency();
  const origCurr = payment.currency || baseCurrency;
  const isDifferentCurrency = origCurr !== baseCurrency;
  const isServerConvertedForBase =
    payment.is_converted &&
    payment.base_currency === baseCurrency &&
    payment.converted_amount !== null &&
    payment.converted_amount !== undefined;
  const convertedVal = isServerConvertedForBase
    ? payment.converted_amount
    : isDifferentCurrency && convert
    ? convert(payment.amount, origCurr)
    : null;
  const hasConversion =
    isDifferentCurrency && convertedVal !== null && !isNaN(convertedVal);

  const originalEmail = getOriginalGmailUrl(payment, gmailEmail);
  const paymentSources = [
    payment.source,
    ...(Array.isArray(payment.linked_sources) ? payment.linked_sources : []),
  ]
    .filter((source) => typeof source === "string")
    .map((source) => source.trim().toLowerCase());
  const normalizedPrimarySource =
    typeof payment.source === "string" ? payment.source.trim().toLowerCase() : "";
  const isGmailSourcedPayment =
    paymentSources.includes("gmail") ||
    !normalizedPrimarySource;
  const isSubscription =
    payment.category === "SUBSCRIPTION" || payment.payment_type === "subscription";
  const isEligiblePotentialRecurring = Boolean(
    payment.is_bank_transaction &&
      !isSubscription &&
      (payment.is_potential_recurring ||
        payment.recurring_classification === "POTENTIAL_RECURRING" ||
        payment.metadata?.recurring_classification === "POTENTIAL_RECURRING") &&
      String(payment.payment_status || "completed").toLowerCase() === "completed"
  );
  const merchantHistory = (allPayments || [])
    .filter(
      (item) =>
        String(item.service_name || "").trim().toLowerCase() ===
          String(payment.service_name || "").trim().toLowerCase() &&
        String(item.payment_status || "completed").toLowerCase() === "completed"
    )
    .sort((a, b) => new Date(b.payment_date || b.created_at) - new Date(a.payment_date || a.created_at))
    .slice(0, 8);

  useEffect(() => {
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onClose]);

  return (
    <div className="payment-modal-backdrop" onMouseDown={onClose}>
      <section
        className="payment-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="payment-modal-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          className="modal-close"
          onClick={onClose}
          aria-label="Close payment details"
        >
          <LuX aria-hidden="true" />
        </button>

        <header className="payment-modal-header">
          <p className="payment-modal-kicker">Payment Details</p>
          <h2 id="payment-modal-title">{payment.service_name}</h2>
        </header>

        {confirmingSub && (
          <form
            className="payment-edit-form confirm-recurring-panel"
            onSubmit={async (event) => {
              event.preventDefault();
              setSaving(true);
              setError("");
              setMessage("");
              try {
                const res = await confirmPotentialRecurringSubscription({
                  bank_transaction_id: payment.metadata?.bank_transaction_id || payment.id,
                  service_name: confirmForm.service_name,
                  amount: Number(confirmForm.amount),
                  currency: confirmForm.currency,
                  billing_cycle: confirmForm.billing_cycle,
                  next_billing_date: confirmForm.next_billing_date || null,
                  category: confirmForm.category,
                  payment_rail: payment.payment_rail || payment.metadata?.payment_rail || "UPI",
                  source: payment.source || "BANK_SANDBOX",
                });
                setConfirmingSub(false);
                setMessage(res.message || "Subscription confirmed and added.");
                await onConfirmSubscription?.(res);
              } catch (confirmErr) {
                setError(confirmErr.message || "Unable to confirm subscription.");
              } finally {
                setSaving(false);
              }
            }}
          >
            <div className="confirm-recurring-header">
              <strong>Confirm &amp; Track Subscription</strong>
              <p>
                Review details from this <code>POTENTIAL_RECURRING</code> pattern before creating a subscription.
                Original bank transactions remain preserved.
              </p>
            </div>
            <label>
              Merchant name
              <input
                required
                maxLength={255}
                value={confirmForm.service_name}
                onChange={(e) => setConfirmForm({ ...confirmForm, service_name: e.target.value })}
              />
            </label>
            <div className="payment-edit-grid">
              <label>
                Amount
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  value={confirmForm.amount}
                  onChange={(e) => setConfirmForm({ ...confirmForm, amount: e.target.value })}
                />
              </label>
              <label>
                Currency
                <input
                  required
                  maxLength={3}
                  value={confirmForm.currency}
                  onChange={(e) => setConfirmForm({ ...confirmForm, currency: e.target.value.toUpperCase() })}
                />
              </label>
            </div>
            <div className="payment-edit-grid">
              <label>
                Cadence
                <select
                  value={confirmForm.billing_cycle}
                  onChange={(e) => setConfirmForm({ ...confirmForm, billing_cycle: e.target.value })}
                >
                  <option value="weekly">Weekly</option>
                  <option value="monthly">Monthly</option>
                  <option value="quarterly">Quarterly</option>
                  <option value="half-yearly">Half-yearly</option>
                  <option value="yearly">Yearly</option>
                </select>
              </label>
              <label>
                Next billing date (optional)
                <input
                  type="date"
                  value={confirmForm.next_billing_date}
                  onChange={(e) => setConfirmForm({ ...confirmForm, next_billing_date: e.target.value })}
                />
              </label>
            </div>
            {merchantHistory.length > 0 && (
              <div className="confirm-recurring-history">
                <span>Observed payment history ({merchantHistory.length})</span>
                <ul>
                  {merchantHistory.map((h) => (
                    <li key={h.id}>
                      <span>{formatShortDate(h.payment_date || h.created_at)}</span>
                      <span>{format(h.amount, h.currency)}</span>
                      <span>{h.payment_rail || h.source}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {error && <p className="payment-edit-error" role="alert">{error}</p>}
            <div className="payment-edit-actions">
              <button type="submit" disabled={saving}>
                {saving ? "Confirming..." : "Confirm Subscription"}
              </button>
              <button type="button" disabled={saving} onClick={() => { setConfirmingSub(false); setError(""); }}>
                Cancel
              </button>
            </div>
          </form>
        )}

        {!confirmingSub && message && <p className="payment-edit-success" role="status">{message}</p>}
        {!confirmingSub && error && !editing && <p className="payment-edit-error" role="alert">{error}</p>}

        {editing && (
          <form
            className="payment-edit-form payment-details-edit-form"
            onSubmit={async (event) => {
              event.preventDefault();
              setSaving(true);
              setError("");
              setMessage("");
              try {
                await onSave(form);
                setEditing(false);
                setMessage("Payment changes saved.");
              } catch (saveError) {
                setError(saveError.message || "Unable to save changes.");
              } finally {
                setSaving(false);
              }
            }}
          >
            <label className="payment-edit-field--wide">
              Merchant name
              <input
                required
                maxLength={255}
                value={form.service_name}
                onChange={(e) => setForm({ ...form, service_name: e.target.value })}
              />
            </label>

            <div className="payment-edit-grid">
              <label>
                Amount
                <input
                  type="number"
                  min="0.01"
                  step="0.01"
                  required
                  value={form.amount}
                  onChange={(e) => setForm({ ...form, amount: e.target.value })}
                />
              </label>
              <label>
                Currency
                <input
                  required
                  maxLength={3}
                  value={form.currency}
                  onChange={(e) => setForm({ ...form, currency: e.target.value.toUpperCase() })}
                />
              </label>
            </div>

            <div className="payment-edit-grid">
              <label>
                Transaction date
                <input
                  type="date"
                  value={form.payment_date}
                  onChange={(e) => setForm({ ...form, payment_date: e.target.value })}
                />
              </label>
              <label>
                Payment type
                <select
                  value={form.payment_type}
                  onChange={(e) => setForm({ ...form, payment_type: e.target.value })}
                >
                  <option value="subscription">Subscription</option>
                  <option value="payment">Payment</option>
                  <option value="unclassified">Unclassified</option>
                </select>
              </label>
            </div>

            <div className="payment-edit-grid">
              <label className={form.payment_type === "subscription" ? "" : "payment-edit-field--wide"}>
                Payment status
                <select
                  value={form.payment_status}
                  onChange={(e) => setForm({ ...form, payment_status: e.target.value })}
                >
                  <option value="completed">Completed</option>
                  <option value="pending">Pending</option>
                  <option value="failed">Failed</option>
                  <option value="refunded">Refunded</option>
                  <option value="needs_review">Needs review</option>
                  <option value="trial">Trial</option>
                </select>
              </label>
              {form.payment_type === "subscription" && (
                <label>
                  Billing cycle
                  <select
                    value={form.billing_cycle}
                    onChange={(e) => setForm({ ...form, billing_cycle: e.target.value })}
                  >
                    <option value="daily">Daily</option>
                    <option value="weekly">Weekly</option>
                    <option value="monthly">Monthly</option>
                    <option value="quarterly">Quarterly</option>
                    <option value="yearly">Yearly</option>
                    <option value="half-yearly">Half-yearly</option>
                  </select>
                </label>
              )}
            </div>

            <div className="payment-edit-grid">
              {form.payment_type === "subscription" && (
                <label>
                  Next renewal date
                  <input
                    type="date"
                    value={form.next_billing_date}
                    onChange={(e) => setForm({ ...form, next_billing_date: e.target.value })}
                  />
                </label>
              )}
              <label className={form.payment_type === "subscription" ? "" : "payment-edit-field--wide"}>
                Notes
                <textarea
                  rows={3}
                  maxLength={2000}
                  value={form.notes}
                  onChange={(e) => setForm({ ...form, notes: e.target.value })}
                />
              </label>
            </div>

            {error && <p className="payment-edit-error" role="alert">{error}</p>}
            {message && <p className="payment-edit-success" role="status">{message}</p>}
            <div className="payment-edit-actions">
              <button type="submit" disabled={saving}>
                {saving ? "Saving…" : "Save changes"}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => { setEditing(false); setError(""); }}
              >
                Cancel
              </button>
            </div>
          </form>
        )}

        <dl>
          <div>
            <dt>Amount &amp; Currency</dt>
            <dd>
              <strong>{format(payment.amount, payment.currency)}</strong>{" "}
              <small>({normalizeCurrency(payment.currency)})</small>
            </dd>
          </div>

          {hasConversion && (
            <div>
              <dt>Converted ({baseCurrency})</dt>
              <dd>
                <span
                  className={`fx-converted-pill ${
                    payment.rate_type === "manual" ? "manual" : ""
                  }`}
                >
                  ≈ {format(convertedVal, baseCurrency)}
                </span>
                {payment.fx_rate && (
                  <small className="fx-rate-note">
                    1 {payment.currency} = {payment.fx_rate} {baseCurrency}
                  </small>
                )}
              </dd>
            </div>
          )}

          <div>
            <dt>Type &amp; Payment Status</dt>
            <dd>
              {payment.is_potential_recurring || payment.recurring_classification === "POTENTIAL_RECURRING"
                ? "Potential Recurring"
                : isSubscription
                ? "Subscription"
                : "Payment"}{" "}
              · <strong style={{ textTransform: "capitalize" }}>{payment.payment_status || "completed"}</strong> ·{" "}
              {formatBillingCycleLabel(payment)}
            </dd>
          </div>

          {(payment.is_potential_recurring || payment.recurring_classification === "POTENTIAL_RECURRING") && (
            <div>
              <dt>Recurring Detection</dt>
              <dd>
                <span className="payment-type potential-recurring">POTENTIAL_RECURRING</span>{" "}
                <small>
                  Detected {payment.potential_recurring_cycle || "recurring"} cadence
                  {payment.potential_recurring_occurrences
                    ? ` across ${payment.potential_recurring_occurrences} completed debits`
                    : ""}
                  {" — not auto-activated as a confirmed subscription."}
                </small>
              </dd>
            </div>
          )}

          <div>
            <dt>Transaction Date</dt>
            <dd>{formatFullDateTime(payment.payment_date || payment.created_at)}</dd>
          </div>

          <div>
            <dt>Source</dt>
            <dd>
              {Array.isArray(payment.linked_sources) && payment.linked_sources.length > 1 ? (
                <span className="payment-meta-badges" style={{ marginTop: 0 }}>
                  {payment.linked_sources.map((src) => (
                    <SourceBadge key={src} source={src} size="sm" />
                  ))}
                </span>
              ) : (
                <SourceBadge source={payment.source || "gmail"} size="sm" />
              )}
              {(payment.payment_rail || payment.metadata?.payment_rail) && (
                <span
                  className={`payment-rail-tag ${
                    String(payment.payment_rail || payment.metadata?.payment_rail).toUpperCase() === "UPI" ? "rail-upi" : ""
                  }`}
                  style={{ marginLeft: "8px" }}
                >
                  {payment.payment_rail || payment.metadata?.payment_rail}
                </span>
              )}
            </dd>
          </div>

          {(payment.bank_name || payment.metadata?.bank_name) && (
            <div>
              <dt>Source Bank</dt>
              <dd>
                {payment.bank_name || payment.metadata?.bank_name}
                {payment.masked_account_number || payment.metadata?.masked_account_number
                  ? ` (${payment.masked_account_number || payment.metadata?.masked_account_number})`
                  : ""}
              </dd>
            </div>
          )}

          {(payment.upi_reference || payment.metadata?.upi_reference || payment.payment_id) && (
            <div>
              <dt>UPI / Transaction Reference</dt>
              <dd>{payment.upi_reference || payment.metadata?.upi_reference || payment.payment_id}</dd>
            </div>
          )}

          {(payment.upi_vpa || payment.metadata?.upi_vpa) && (
            <div>
              <dt>UPI VPA</dt>
              <dd>{payment.upi_vpa || payment.metadata?.upi_vpa}</dd>
            </div>
          )}

          {(payment.narration_summary || payment.metadata?.narration_summary) && (
            <div>
              <dt>Bank Narration</dt>
              <dd>{payment.narration_summary || payment.metadata?.narration_summary}</dd>
            </div>
          )}

          <div>
            <dt>AI Confidence Score</dt>
            <dd>
              {payment.confidence >= 90 ? "High" : "Medium"} (
              {payment.confidence || 80}%)
            </dd>
          </div>

          {payment.unusual_amount && (
            <div>
              <dt>Unusual Payment</dt>
              <dd>
                Higher than your {formatCurrency(payment.average_amount, payment.currency)} average
              </dd>
            </div>
          )}

          {payment.price_change > 0 && (
            <div>
              <dt>Price Change</dt>
              <dd>
                {formatCurrency(
                  payment.prior_amount ?? payment.previous_amount,
                  payment.currency
                )}{" "}
                → {formatCurrency(payment.amount, payment.currency)} (+
                {formatCurrency(payment.price_change, payment.currency)}
                {payment.price_change_pct ? `, +${payment.price_change_pct}%` : ""})
              </dd>
            </div>
          )}
        </dl>

        <div className="payment-modal-footer">
          {!editing && !confirmingSub && isEligiblePotentialRecurring && (
            <button
              type="button"
              className="confirm-track-sub-btn"
              onClick={() => {
                setConfirmingSub(true);
                setError("");
                setMessage("");
              }}
            >
              <LuCircleCheck aria-hidden="true" /> Confirm &amp; Track Subscription
            </button>
          )}
          {!editing && !confirmingSub && !payment.is_bank_transaction && !isGmailSourcedPayment && (
            <button type="button" className="payment-edit-btn" onClick={() => { setEditing(true); setMessage(""); }}>
              <LuPencil aria-hidden="true"/> Edit payment
            </button>
          )}
          {originalEmail ? (
            <a
              className="gmail-original-link"
              href={originalEmail}
              target={isMobileOrSmallScreen() ? "_self" : "_blank"}
              rel="noopener noreferrer"
              onClick={(event) => {
                openGmailSafely(originalEmail, event);
              }}
              aria-label={`View in Gmail for ${payment.service_name}`}
            >
              <span>View Original Email</span>
              <LuExternalLink aria-hidden="true" />
            </a>
          ) : (
            <span className="email-unavailable-text">
              {payment.source === "BANK_SANDBOX"
                ? `Synced from BANK_SANDBOX (${payment.metadata?.bank_name || "AA"} ${payment.metadata?.masked_account_number || ""})`
                : payment.source === "gmail"
                ? "Original Gmail link unavailable"
                : payment.source === "sms"
                ? "Imported from SMS"
                : "Manual entry"}
            </span>
          )}

          {!payment.is_bank_transaction && (
            <button
              type="button"
              className="ignore-payment-btn"
              onClick={onIgnore}
            >
              Ignore Payment
            </button>
          )}
        </div>
      </section>
    </div>
  );
}
