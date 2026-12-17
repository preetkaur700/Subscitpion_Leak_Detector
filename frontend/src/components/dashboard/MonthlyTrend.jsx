import {
  AreaChart,
  Area,
  CartesianGrid,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { useTheme } from "../../context/ThemeContext";

export default function MonthlyTrend({ data }) {
  const { isDark } = useTheme();
  return (
    <div className="dashboard-card">
      <h3>Monthly Spending</h3>

      <ResponsiveContainer width="100%" height={300}>
        <AreaChart data={data}>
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

          <Area
            type="monotone"
            dataKey="total"
            stroke={isDark ? "#8b5cf6" : "#7C3AED"}
            fill={isDark ? "rgba(139, 92, 246, 0.28)" : "rgba(124, 58, 237, 0.16)"}
          />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
