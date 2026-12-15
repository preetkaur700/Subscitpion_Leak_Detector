
export default function TopServices({ payments }) {

  const grouped = {};

  payments.forEach(p => {

    if (!grouped[p.service_name]) {
      grouped[p.service_name] = 0;
    }

    grouped[p.service_name] += Number(p.amount);

  });

  const services = Object.entries(grouped)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5);

  return (

    <div className="dashboard-card">

      <h3>Top Spending Services</h3>

      {services.map(([name, total]) => (

        <div
          className="service-item"
          key={name}
        >

          <span>{name}</span>

          <b>₹ {total.toFixed(2)}</b>

        </div>

      ))}

    </div>

  );

}