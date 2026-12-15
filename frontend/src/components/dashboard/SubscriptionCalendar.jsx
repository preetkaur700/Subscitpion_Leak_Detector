import { formatCalendarDate } from "../../utils/dateFormat";

export default function SubscriptionCalendar({ payments }) {
  const renewals = payments.filter(
    (p) => p.next_billing_date
  );

  return (
    <div className="dashboard-card">
      <h3>Upcoming Renewals</h3>

      {renewals.length === 0 ? (
        <p>No renewals found.</p>
      ) : (
        renewals.map((item) => (
          <div
            key={item.id}
            className="renewal-item"
          >
            <div>{item.service_name}</div>

            <span>
              {formatCalendarDate(item.next_billing_date)}
            </span>
          </div>
        ))
      )}
    </div>
  );
}