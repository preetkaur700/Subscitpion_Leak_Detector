import { formatCurrency } from "../../utils/currency";

export default function ActiveSubscriptions({ payments }) {
  const subscriptions = (payments || []).filter(
    (p) => p.payment_type === "subscription"
  );

  return (
    <div className="dashboard-card">

      <h2>Active Subscriptions</h2>

      {subscriptions.length === 0 ? (
        <p>No subscriptions found.</p>
      ) : (
        subscriptions.map((sub) => (
          <div className="subscription-item" key={sub.id}>

            <div>
              <h3>{sub.service_name}</h3>
              <p>{sub.billing_cycle}</p>
            </div>

            <div className="subscription-price">
              {formatCurrency(sub.amount, sub.currency)}
            </div>

          </div>
        ))
      )}

    </div>
  );
}
