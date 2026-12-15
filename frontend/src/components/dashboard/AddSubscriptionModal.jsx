import { useState } from "react";
import { FaTimes, FaPlus, FaCheckCircle, FaSpinner } from "react-icons/fa";
import { addSubscription } from "../../services/paymentApi";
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

export default function AddSubscriptionModal({ isOpen, onClose, onSuccess, onAdded }) {
  const [serviceName, setServiceName] = useState("");
  const [amount, setAmount] = useState("");
  const [currency, setCurrency] = useState("INR");
  const [billingCycle, setBillingCycle] = useState("monthly");
  const [category, setCategory] = useState("Entertainment");
  const [nextBillingDate, setNextBillingDate] = useState(() => todayLocalYmd(1));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);

  if (!isOpen) return null;

  async function handleSubmit(e) {
    e.preventDefault();
    if (!serviceName.trim()) {
      setError("Please provide a service or merchant name.");
      return;
    }
    const numAmount = parseFloat(amount);
    if (isNaN(numAmount) || numAmount <= 0) {
      setError("Please enter a valid subscription amount.");
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      await addSubscription({
        service_name: serviceName.trim(),
        amount: numAmount,
        currency,
        billing_cycle: billingCycle,
        category,
        next_billing_date: nextBillingDate || null,
        payment_type: "subscription",
      });

      const callback = onSuccess || onAdded;
      if (callback) await callback();
      onClose();
    } catch (err) {
      setError(err.message || "Failed to add subscription.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="payment-modal-backdrop" onMouseDown={onClose}>
      <section
        className="payment-modal add-subscription-modal"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-sub-title"
      >
        <button className="modal-close" onClick={onClose} aria-label="Close">
          <FaTimes />
        </button>

        <div className="modal-title-wrap">
          <div className="modal-title-icon">
            <FaPlus />
          </div>
          <div>
            <h2 id="add-sub-title">Add Subscription</h2>
            <p className="modal-subtitle">
              Manually track recurring subscriptions even without connecting Gmail.
            </p>
          </div>
        </div>

        {error && <div className="modal-error-banner">{error}</div>}

        <form onSubmit={handleSubmit} className="add-sub-form">
          <div className="form-group">
            <label htmlFor="service-name">Subscription Name *</label>
            <input
              id="service-name"
              type="text"
              placeholder="e.g. Netflix, Spotify, Prime, AWS, GitHub"
              value={serviceName}
              onChange={(e) => setServiceName(e.target.value)}
              required
              autoFocus
            />
          </div>

          <div className="form-row">
            <div className="form-group flex-2">
              <label htmlFor="amount">Amount *</label>
              <input
                id="amount"
                type="number"
                step="0.01"
                min="0.01"
                placeholder="499.00"
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                required
              />
            </div>

            <div className="form-group flex-1">
              <label htmlFor="currency">Currency</label>
              <select
                id="currency"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
              >
                {CURRENCIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="form-row">
            <div className="form-group flex-1">
              <label htmlFor="billing-cycle">Billing Frequency</label>
              <select
                id="billing-cycle"
                value={billingCycle}
                onChange={(e) => setBillingCycle(e.target.value)}
              >
                {BILLING_CYCLES.map((bc) => (
                  <option key={bc.value} value={bc.value}>
                    {bc.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="form-group flex-1">
              <label htmlFor="category">Category</label>
              <select
                id="category"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                {CATEGORIES.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="form-group">
            <label htmlFor="next-billing">Next Payment Date</label>
            <input
              id="next-billing"
              type="date"
              value={nextBillingDate}
              onChange={(e) => setNextBillingDate(e.target.value)}
            />
          </div>

          <div className="modal-form-actions">
            <button
              type="button"
              className="btn-cancel"
              onClick={onClose}
              disabled={submitting}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn-submit"
              disabled={submitting}
            >
              {submitting ? (
                <>
                  <FaSpinner className="spin-icon" /> Saving...
                </>
              ) : (
                <>
                  <FaCheckCircle /> Save Subscription
                </>
              )}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
