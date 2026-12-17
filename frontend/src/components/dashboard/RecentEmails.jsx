export default function RecentEmails({
  payments,
}) {
  return (
    <div className="dashboard-card">
      <h3>Recent Email Payments</h3>

      {(payments || []).slice(0, 5).map((item) => (
        <div
          key={item.id}
          className="activity-item"
        >
          <b>{item.service_name}</b>

          <span>₹ {item.amount}</span>
        </div>
      ))}
    </div>
  );
}
