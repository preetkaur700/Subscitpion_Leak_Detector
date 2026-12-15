import { formatCurrency } from "../../utils/currency";

export default function RecentActivity({ payments }) {
  return (
    <div className="dashboard-card">
      <h3>Recent Activity</h3>

      {payments.slice(0, 5).map((item) => (
        <div className="activity-item" key={item.id}>
          <div>
            <h4>{item.service_name}</h4>
            <small>{item.created_at.substring(0, 10)}</small>
          </div>

          <span>
            {formatCurrency(item.amount, item.currency)}
          </span>
        </div>
      ))}
    </div>
  );
}
