import { NavLink } from "react-router-dom";
import {
  LuLayoutDashboard,
  LuCreditCard,
  LuRepeat,
  LuCpu,
} from "react-icons/lu";

const ITEMS = [
  { to: "/dashboard", label: "Dashboard", icon: LuLayoutDashboard, end: true },
  { to: "/payments", label: "Payments", icon: LuCreditCard },
  { to: "/subscriptions", label: "Subscriptions", icon: LuRepeat },
  { to: "/insights", label: "AI Insights", icon: LuCpu },
];

export default function MobileBottomNav() {
  return (
    <nav className="mobile-bottom-nav" aria-label="Mobile dashboard navigation">
      {ITEMS.map(({ to, label, icon: Icon, end }) => (
        <NavLink
          key={to}
          to={to}
          end={end}
          className={({ isActive }) =>
            `mobile-bottom-nav-item${isActive ? " is-active" : ""}`
          }
        >
          <Icon aria-hidden="true" />
          <span>{label}</span>
        </NavLink>
      ))}
    </nav>
  );
}
