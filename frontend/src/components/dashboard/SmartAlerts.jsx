import { formatCurrency } from "../../utils/currency";
import { formatCalendarDate } from "../../utils/dateFormat";

export default function SmartAlerts({ payments }) {
  const alerts = (payments || []).filter((p) => p.next_billing_date);

  return (
    <div className="dashboard-card">
      <h2>Upcoming Renewals</h2>

      {alerts.length === 0 ? (
        <p>No upcoming renewals.</p>
      ) : (
        alerts.map((item) => (
          <div className="alert-item" key={item.id}>
            <div>
              <strong>{item.service_name}</strong>
              <p>Renews on {formatCalendarDate(item.next_billing_date)}</p>
            </div>

            <span className="renew-price">
              {formatCurrency(item.amount, item.currency)}
            </span>
          </div>
        ))
      )}
    </div>
  );
}
