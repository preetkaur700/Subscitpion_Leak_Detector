import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from "recharts";
import { useTheme } from "../../context/ThemeContext";

export default function SpendingChart({ data }) {
  const { isDark } = useTheme();
  const chartData = (data || []).map((item) => ({
    month: formatMonth(item.month),
    total: Number(item.total),
  }));

  return (
    <div className="chart-card">
      <h2>Monthly Spending</h2>

      <ResponsiveContainer width="100%" height={320}>
        <BarChart data={chartData}>
          <CartesianGrid stroke={isDark ? "#2f3158" : "#E9DDFB"} vertical={false} />
          <XAxis
            dataKey="month"
            axisLine={{ stroke: isDark ? "#2f3158" : "#E9DDFB" }}
            tickLine={false}
            tick={{ fill: isDark ? "#cbd5e1" : "#8B8498", fontSize: 12 }}
          />
          <YAxis
            axisLine={false}
            tickLine={false}
            tick={{ fill: isDark ? "#cbd5e1" : "#8B8498", fontSize: 12 }}
          />
          <Tooltip
            contentStyle={
              isDark
                ? { background: "#18233d", border: "1px solid #52617e", color: "#ffffff", borderRadius: "10px" }
                : { background: "#FFFFFF", border: "1px solid #E9DDFB", color: "#171329", borderRadius: "10px", boxShadow: "0 10px 24px rgba(15, 23, 42, 0.08)" }
            }
          />
          <Bar
            dataKey="total"
            fill={isDark ? "#8b5cf6" : "#7C3AED"}
            radius={[10, 10, 0, 0]}
          />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

function formatMonth(value) {
  const monthValue = String(value || "");
  const date = /^\d{4}-\d{2}$/.test(monthValue)
    ? new Date(`${monthValue}-01T00:00:00`)
    : new Date(monthValue);

  return Number.isNaN(date.getTime())
    ? monthValue
    : new Intl.DateTimeFormat("en-US", { month: "short", year: "2-digit" }).format(date);
}
