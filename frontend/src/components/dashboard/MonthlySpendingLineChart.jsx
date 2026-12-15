import { useMemo, useState } from "react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from "recharts";
import { FiBarChart2 } from "react-icons/fi";
import { currencySymbol, formatCurrency } from "../../utils/currency";
import { useCurrency } from "../../context/CurrencyContext";
import { useTheme } from "../../context/ThemeContext";

const RANGE_DEFINITIONS = [
  { id: "24h", label: "24 Hours" },
  { id: "1w", label: "1 Week" },
  { id: "1m", label: "1 Month" },
  { id: "6m", label: "6 Months" },
  { id: "1y", label: "1 Year" },
];

function CustomTooltip({ active, payload, label, currency }) {
  if (!active || !payload || !payload.length) return null;
  const val = Number(payload[0]?.value) || 0;
  return (
    <div className="spending-chart-tooltip">
      <span className="spending-chart-tooltip-label">{label}</span>
      <strong className="spending-chart-tooltip-value">
        {formatCurrency(val, currency)}
      </strong>
    </div>
  );
}

function resolvePaymentAmount(p, currency, convert) {
  if (
    p.is_converted &&
    p.base_currency === currency &&
    p.converted_amount !== null &&
    p.converted_amount !== undefined
  ) {
    return Number(p.converted_amount) || 0;
  }
  if (String(p.currency || "").toUpperCase() === String(currency).toUpperCase()) {
    return Number(p.amount) || 0;
  }
  if (convert) {
    const conv = convert(p.amount, p.currency);
    return conv !== null && !Number.isNaN(conv) ? conv : 0;
  }
  return 0;
}

export default function MonthlySpendingLineChart({
  payments = [],
  currency = "INR",
  convert,
}) {
  const { currencies } = useCurrency();
  const { isDark } = useTheme();
  const sym = currencySymbol(currency, currencies?.custom_currencies);
  const [referenceNow] = useState(() => Date.now());

  // Only offer timeframes supported by actual timestamps present in user's payment records
  const supportedRanges = useMemo(() => {
    const now = referenceNow;
    const hourMs = 3600 * 1000;
    const dayMs = 24 * hourMs;
    let has24h = false;
    let has1w = false;
    let has1m = false;
    let has6m = false;
    let has1y = false;

    for (const p of payments) {
      const raw = p.payment_date || p.created_at;
      if (!raw) continue;
      const dt = new Date(raw);
      if (Number.isNaN(dt.getTime())) continue;
      const diff = now - dt.getTime();
      if (diff < 0) continue;

      const hasTimeOfDay =
        typeof raw === "string" ? /[T ]\d{2}:\d{2}/.test(raw) : true;
      if (diff <= 24 * hourMs && hasTimeOfDay) has24h = true;
      if (diff <= 7 * dayMs) has1w = true;
      if (diff <= 31 * dayMs) has1m = true;
      if (diff <= 185 * dayMs) has6m = true;
      if (diff <= 366 * dayMs) has1y = true;
    }

    const available = RANGE_DEFINITIONS.filter((r) => {
      if (r.id === "24h") return has24h;
      if (r.id === "1w") return has1w;
      if (r.id === "1m") return has1m;
      if (r.id === "6m") return has6m;
      if (r.id === "1y") return has1y;
      return false;
    });

    if (available.length > 0) return available;
    return RANGE_DEFINITIONS.filter((r) => r.id === "6m" || r.id === "1y");
  }, [payments, referenceNow]);

  const [selectedRange, setSelectedRange] = useState("6m");

  const activeRange = useMemo(() => {
    if (supportedRanges.some((r) => r.id === selectedRange)) {
      return selectedRange;
    }
    const preferred =
      supportedRanges.find((r) => r.id === "6m") ||
      supportedRanges.find((r) => r.id === "1m") ||
      supportedRanges[supportedRanges.length - 1];
    return preferred ? preferred.id : "6m";
  }, [supportedRanges, selectedRange]);

  const chartData = useMemo(() => {
    const now = new Date(referenceNow);
    const buckets = [];
    const bucketMap = new Map();

    if (activeRange === "24h") {
      // 6 four-hour intervals over last 24 hours
      for (let i = 5; i >= 0; i--) {
        const d = new Date(now.getTime() - i * 4 * 3600 * 1000);
        const slotHour = Math.floor(d.getHours() / 4) * 4;
        const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}-${slotHour}`;
        const label = `${String(slotHour).padStart(2, "0")}:00`;
        const entry = { key, label, total: 0 };
        buckets.push(entry);
        bucketMap.set(key, entry);
      }

      for (const p of payments) {
        const raw = p.payment_date || p.created_at;
        if (!raw) continue;
        const d = new Date(raw);
        if (Number.isNaN(d.getTime())) continue;
        const slotHour = Math.floor(d.getHours() / 4) * 4;
        const key = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}-${slotHour}`;
        const bucket = bucketMap.get(key);
        if (!bucket) continue;
        bucket.total =
          Math.round((bucket.total + resolvePaymentAmount(p, currency, convert) + Number.EPSILON) * 100) /
          100;
      }
      return buckets;
    }

    if (activeRange === "1w") {
      for (let i = 6; i >= 0; i--) {
        const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
          d.getDate()
        ).padStart(2, "0")}`;
        const label = new Intl.DateTimeFormat("en-US", { weekday: "short" }).format(d);
        const entry = { key, label, total: 0 };
        buckets.push(entry);
        bucketMap.set(key, entry);
      }

      for (const p of payments) {
        const raw = p.payment_date || p.created_at;
        if (!raw) continue;
        const d = new Date(raw);
        if (Number.isNaN(d.getTime())) continue;
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(
          d.getDate()
        ).padStart(2, "0")}`;
        const bucket = bucketMap.get(key);
        if (!bucket) continue;
        bucket.total =
          Math.round((bucket.total + resolvePaymentAmount(p, currency, convert) + Number.EPSILON) * 100) /
          100;
      }
      return buckets;
    }

    if (activeRange === "1m") {
      // 4 weekly buckets across last 30 days
      for (let w = 3; w >= 0; w--) {
        const startDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (w + 1) * 7 + 1);
        const endDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() - w * 7);
        endDay.setHours(23, 59, 59, 999);
        const label = `${startDay.toLocaleDateString("en-US", { month: "short", day: "numeric" })}`;
        buckets.push({
          key: `w-${w}`,
          label,
          start: startDay.getTime(),
          end: endDay.getTime(),
          total: 0,
        });
      }

      for (const p of payments) {
        const raw = p.payment_date || p.created_at;
        if (!raw) continue;
        const t = new Date(raw).getTime();
        if (Number.isNaN(t)) continue;
        const bucket = buckets.find((b) => t >= b.start && t <= b.end);
        if (!bucket) continue;
        bucket.total =
          Math.round((bucket.total + resolvePaymentAmount(p, currency, convert) + Number.EPSILON) * 100) /
          100;
      }
      return buckets;
    }

    // 6 Months or 1 Year monthly buckets
    const count = activeRange === "1y" ? 12 : 6;
    for (let i = count - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      const label = new Intl.DateTimeFormat("en-US", { month: "short" }).format(d);
      const entry = { key, label, total: 0 };
      buckets.push(entry);
      bucketMap.set(key, entry);
    }

    for (const p of payments) {
      const rawDate = p.payment_date || p.created_at;
      if (!rawDate) continue;
      const d = new Date(rawDate);
      if (Number.isNaN(d.getTime())) continue;

      const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
      const bucket = bucketMap.get(key);
      if (!bucket) continue;

      bucket.total =
        Math.round((bucket.total + resolvePaymentAmount(p, currency, convert) + Number.EPSILON) * 100) /
        100;
    }

    return buckets;
  }, [payments, activeRange, currency, convert, referenceNow]);

  const hasSpending = useMemo(
    () => chartData.some((item) => item.total > 0),
    [chartData]
  );

  const gridColor = isDark ? "rgba(255, 255, 255, 0.08)" : "#E9DDFB";
  const tickColor = isDark ? "#94A3B8" : "#8B8498";
  const strokeColor = isDark ? "#A855F7" : "#7C3AED";
  const dotStroke = isDark ? "#121829" : "#FFFFFF";
  const activeDotRing = isDark ? "rgba(168, 85, 247, 0.28)" : "#F3E8FF";

  return (
    <article
      className="dashboard-card lavender-card chart-section-card"
      aria-label="Monthly Spending Chart"
    >
      <div className="card-section-header chart-header-wrap">
        <div>
          <h3 className="card-section-title">Monthly Spending</h3>
        </div>

        <div className="chart-range-pills" role="tablist" aria-label="Spending timeframe filter">
          {supportedRanges.map((range) => (
            <button
              key={range.id}
              type="button"
              role="tab"
              aria-selected={activeRange === range.id}
              className={`chart-range-pill ${activeRange === range.id ? "is-active" : ""}`}
              onClick={() => setSelectedRange(range.id)}
            >
              {range.label}
            </button>
          ))}
        </div>
      </div>

      {!payments.length || !hasSpending ? (
        <div className="chart-empty-state">
          <span className="chart-empty-icon" aria-hidden="true">
            <FiBarChart2 />
          </span>
          <p className="chart-empty-title">No spending recorded in this period</p>
          <p className="chart-empty-sub">
            Sync your Gmail receipts or add a subscription to visualize your real spending curve.
          </p>
        </div>
      ) : (
        <div className="spending-chart-canvas">
          <ResponsiveContainer width="100%" height={240}>
            <AreaChart
              data={chartData}
              margin={{ top: 12, right: 12, left: -4, bottom: 4 }}
            >
              <defs>
                <linearGradient id="purpleSpendingGradient" x1="0" y1="0" x2="0" y2="1">
                  <stop
                    offset="0%"
                    stopColor={isDark ? "#A855F7" : "#9333EA"}
                    stopOpacity={0.28}
                  />
                  <stop
                    offset="100%"
                    stopColor={isDark ? "#A855F7" : "#F3E8FF"}
                    stopOpacity={0.02}
                  />
                </linearGradient>
              </defs>
              <CartesianGrid
                stroke={gridColor}
                strokeDasharray="3 3"
                vertical={false}
              />
              <XAxis
                dataKey="label"
                axisLine={false}
                tickLine={false}
                tick={{ fill: tickColor, fontSize: 12, fontWeight: 500 }}
                dy={8}
              />
              <YAxis
                axisLine={false}
                tickLine={false}
                tick={{ fill: tickColor, fontSize: 12 }}
                tickFormatter={(val) =>
                  val >= 1000 ? `${sym}${(val / 1000).toFixed(1)}k` : `${sym}${val}`
                }
                width={56}
              />
              <Tooltip
                content={<CustomTooltip currency={currency} />}
                cursor={{ stroke: strokeColor, strokeWidth: 1, strokeDasharray: "3 3" }}
              />
              <Area
                type="monotone"
                dataKey="total"
                stroke={strokeColor}
                strokeWidth={2.75}
                fill="url(#purpleSpendingGradient)"
                dot={{ r: 3.5, fill: strokeColor, stroke: dotStroke, strokeWidth: 2 }}
                activeDot={{ r: 6, fill: strokeColor, stroke: activeDotRing, strokeWidth: 4 }}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </article>
  );
}
