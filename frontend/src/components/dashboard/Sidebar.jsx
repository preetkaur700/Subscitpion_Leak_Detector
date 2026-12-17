import { useEffect } from "react";
import {
  LuLayoutDashboard,
  LuCreditCard,
  LuRepeat,
  LuChartColumn,
  LuCpu,
  LuBell,
  LuSettings,
  LuUserRound,
  LuLogOut,
  LuX,
  LuChevronLeft,
  LuChevronRight,
} from "react-icons/lu";
import { NavLink, useLocation } from "react-router-dom";
import { logoutUser } from "../../services/apiClient";
import BrandLogo from "../BrandLogo";

const PRIMARY_NAV_ITEMS = [
  { to: "/dashboard", label: "Dashboard", icon: LuLayoutDashboard },
  { to: "/payments", label: "Payments", icon: LuCreditCard },
  { to: "/subscriptions", label: "Subscriptions", icon: LuRepeat },
  { to: "/analytics", label: "Analytics", icon: LuChartColumn },
  { to: "/insights", label: "AI Insights", icon: LuCpu },
  { to: "/notifications", label: "Notifications", icon: LuBell },
];

export default function Sidebar({
  isOpen,
  onClose,
  isCollapsed = false,
  onToggleCollapse,
}) {
  const location = useLocation();
  useEffect(() => {
    if (!isOpen || !onClose) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === "Escape") {
        onClose();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, onClose]);

  function logout() {
    logoutUser();
  }

  return (
    <aside
      className={`sidebar ${isOpen ? "sidebar-open" : ""} ${
        isCollapsed ? "sidebar-collapsed" : ""
      }`}
      aria-label="Primary Sidebar Navigation"
    >
      {onToggleCollapse && (
        <button
          type="button"
          className="sidebar-collapse-arrow"
          onClick={onToggleCollapse}
          aria-label={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
          title={isCollapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {isCollapsed ? (
            <LuChevronRight aria-hidden="true" />
          ) : (
            <LuChevronLeft aria-hidden="true" />
          )}
        </button>
      )}

      {/* Top Section: Brand Logo */}
      <div className="logo">
        <NavLink to="/dashboard" className="sidebar-brand-link" onClick={onClose}>
          <BrandLogo
            variant={isCollapsed ? "icon" : "horizontal"}
            size={isCollapsed ? "sm" : "md"}
          />
        </NavLink>
        <button
          type="button"
          className="sidebar-close"
          aria-label="Close navigation menu"
          onClick={onClose}
        >
          <LuX aria-hidden="true" />
        </button>
      </div>

      {/* Middle Section: Scrollable Main Navigation */}
      <nav className="sidebar-nav" aria-label="Dashboard Navigation">
        {PRIMARY_NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              className={({ isActive }) => (isActive ? "menu active" : "menu")}
              onClick={onClose}
              title={isCollapsed ? item.label : undefined}
            >
              <span className="menu-symbol" aria-hidden="true">
                <Icon />
              </span>
              {!isCollapsed && <span className="menu-label">{item.label}</span>}
            </NavLink>
          );
        })}
      </nav>

      {/* Bottom Section: Pinned Sidebar Footer (Settings + Logout) */}
      <div className="sidebar-bottom-group">
        <NavLink
          to="/settings?tab=account"
          className={() => `menu sidebar-profile-link${location.pathname === "/settings" && new URLSearchParams(location.search).get("tab") === "account" ? " active" : ""}`}
          onClick={onClose}
          title={isCollapsed ? "Profile" : undefined}
        >
          <span className="menu-symbol" aria-hidden="true">
            <LuUserRound />
          </span>
          {!isCollapsed && <span className="menu-label">Profile</span>}
        </NavLink>
        <NavLink
          to="/settings"
          className={() => `menu${location.pathname === "/settings" && new URLSearchParams(location.search).get("tab") !== "account" ? " active" : ""}`}
          onClick={onClose}
          title={isCollapsed ? "Settings" : undefined}
        >
          <span className="menu-symbol" aria-hidden="true">
            <LuSettings />
          </span>
          {!isCollapsed && <span className="menu-label">Settings</span>}
        </NavLink>

        <div className="sidebar-footer-actions">
          <button
            type="button"
            className="sidebar-logout"
            onClick={logout}
            title={isCollapsed ? "Logout" : undefined}
          >
            <span className="menu-symbol" aria-hidden="true">
              <LuLogOut />
            </span>
            {!isCollapsed && <span>Logout</span>}
          </button>
        </div>
      </div>
    </aside>
  );
}
