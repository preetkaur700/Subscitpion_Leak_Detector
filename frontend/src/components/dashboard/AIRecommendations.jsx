export default function AIRecommendations({
  payments,
}) {
  const expensive = payments.filter(
    (p) => Number(p.amount) > 1000
  );

  return (
    <div className="dashboard-card">
      <h3>AI Recommendations</h3>

      {expensive.length === 0 ? (
        <p>No recommendations.</p>
      ) : (
        expensive.map((item) => (
          <div key={item.id}>
            • Review{" "}
            <b>{item.service_name}</b> (₹
            {item.amount})
          </div>
        ))
      )}
    </div>
  );
}