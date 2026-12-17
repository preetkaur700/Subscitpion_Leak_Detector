import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { useTheme } from "../../context/ThemeContext";

const CATEGORY_LABELS = {
  subscription: "Subscription",
  payment: "Standard Payment",
};

export default function SubscriptionCategoryChart({ payments }) {
  const { isDark } = useTheme();
  const categoryMap = {};

  (payments || []).forEach((payment) => {
    const type = payment.payment_type || "Unknown";

    categoryMap[type] = (categoryMap[type] || 0) + 1;
  });

  const chartData = Object.keys(categoryMap).map((key) => ({
    name: CATEGORY_LABELS[key] || key,
    value: categoryMap[key],
  }));

  return (
    <div className="dashboard-card">

      <h2>Payment Categories</h2>

      <ResponsiveContainer width="100%" height={260}>
        <BarChart data={chartData} margin={{ left: 12 }}>
          <CartesianGrid stroke={isDark ? "#313958" : "#E9DDFB"} vertical={false} />
          <XAxis
            dataKey="name"
            axisLine={{ stroke: isDark ? "#313958" : "#E9DDFB" }}
            tickLine={false}
            tick={{ fill: isDark ? "#cbd5e1" : "#8B8498", fontSize: 12 }}
          />
          <YAxis
            allowDecimals={false}
            axisLine={false}
            tickLine={false}
            tick={{ fill: isDark ? "#cbd5e1" : "#8B8498", fontSize: 12 }}
          />
          <Tooltip
            cursor={{ fill: isDark ? "rgba(139, 92, 246, 0.12)" : "rgba(124, 58, 237, 0.08)" }}
            contentStyle={
              isDark
                ? { background: "#18233d", border: "1px solid #52617e", color: "#ffffff", borderRadius: "10px" }
                : { background: "#FFFFFF", border: "1px solid #E9DDFB", color: "#171329", borderRadius: "10px", boxShadow: "0 10px 24px rgba(15, 23, 42, 0.08)" }
            }
          />
          <Bar dataKey="value" fill={isDark ? "#9333ea" : "#7C3AED"} radius={[6, 6, 0, 0]} />
        </BarChart>
      </ResponsiveContainer>

    </div>
  );
}
