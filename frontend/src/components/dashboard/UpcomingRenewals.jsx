import { formatCurrency } from "../../utils/currency";
import { formatCalendarDate } from "../../utils/dateFormat";

export default function UpcomingRenewals({ payments }) {
  const renewals = (payments || []).filter((p) => p.next_billing_date);

  return (
    <div className="dashboard-card">
      <h3>Upcoming Renewals</h3>

      {renewals.length === 0 ? (
        <p>No upcoming renewals.</p>
      ) : (
        renewals.map((item) => (
          <div className="renewal-item" key={item.id}>
            <div>
              <h4>{item.service_name}</h4>
              <small>{formatCalendarDate(item.next_billing_date)}</small>
            </div>

            <span>{formatCurrency(item.amount, item.currency)}</span>
          </div>
        ))
      )}
    </div>
  );
}
