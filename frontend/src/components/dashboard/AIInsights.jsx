export default function AIInsights({ summary }) {
  const total = Number(summary?.total_spending || 0);
  const subscriptions = Number(summary?.total_subscriptions || 0);

  let advice = "Great! Your spending looks under control.";

  if (total > 5000) {
    advice =
      "Your spending is higher than usual. Review subscriptions you no longer use.";
  }

  if (subscriptions === 0) {
    advice =
      "No recurring subscriptions detected yet. Scan your Gmail again.";
  }

  return (
    <div className="dashboard-card">
      <h2>🤖 AI Insights</h2>

      <div className="insight-box">
        <h3>Total detected spending</h3>
        <h1>₹{total.toLocaleString()}</h1>

        <p>{advice}</p>
      </div>
    </div>
  );
}
