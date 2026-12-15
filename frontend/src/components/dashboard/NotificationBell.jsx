import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  FaBell,
  FaCalendarAlt,
  FaChartLine,
  FaCheck,
  FaCheckDouble,
  FaCreditCard,
  FaExclamationTriangle,
  FaPlusCircle,
  FaSyncAlt,
} from "react-icons/fa";
import {
  getNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "../../services/notificationApi";

function formatRelativeTime(dateString) {
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return "";
  const diffSec = Math.round((Date.now() - date.getTime()) / 1000);
  if (diffSec < 60) return "Just now";
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHours = Math.round(diffMin / 60);
  if (diffHours < 24) return `${diffHours}h ago`;
  const diffDays = Math.round(diffHours / 24);
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) return `${diffDays}d ago`;
  return date.toLocaleDateString("en-IN", { month: "short", day: "numeric" });
}

function getDestination(notification) {
  switch (notification.type) {
    case "renewal_approaching":
    case "new_subscription":
    case "price_increase":
      return "/subscriptions";
    case "leak_detected":
      return "/insights";
    case "unusual_payment":
      return "/payments";
    case "sync_failure":
      return "/settings";
    default:
      return "/dashboard";
  }
}

function getNotificationIcon(type) {
  switch (type) {
    case "renewal_approaching":
      return <FaCalendarAlt className="notif-icon notif-icon-renewal" />;
    case "new_subscription":
      return <FaPlusCircle className="notif-icon notif-icon-new" />;
    case "price_increase":
      return <FaChartLine className="notif-icon notif-icon-price" />;
    case "leak_detected":
      return <FaExclamationTriangle className="notif-icon notif-icon-leak" />;
    case "unusual_payment":
      return <FaCreditCard className="notif-icon notif-icon-unusual" />;
    case "sync_failure":
      return <FaSyncAlt className="notif-icon notif-icon-sync" />;
    default:
      return <FaBell className="notif-icon notif-icon-default" />;
  }
}

export default function NotificationBell({ className = "" }) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState("all"); // "all" | "unread"
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const containerRef = useRef(null);
  const navigate = useNavigate();

  const loadNotifications = async () => {
    try {
      if (!localStorage.getItem("token")) return;
      const data = await getNotifications({ limit: 40 });
      setNotifications(data.notifications || []);
      setUnreadCount(data.unread_count || 0);
    } catch (err) {
      console.warn("Failed to load notifications:", err.message);
    }
  };

  useEffect(() => {
    loadNotifications();

    const handleRefresh = () => loadNotifications();
    const handleAccountChange = () => {
      setNotifications([]);
      setUnreadCount(0);
      loadNotifications();
    };
    window.addEventListener("subsense-notifications-refresh", handleRefresh);
    window.addEventListener("subsense-account-changed", handleAccountChange);

    // Periodic check every 60 seconds
    const interval = setInterval(loadNotifications, 60000);

    return () => {
      window.removeEventListener("subsense-notifications-refresh", handleRefresh);
      window.removeEventListener("subsense-account-changed", handleAccountChange);
      clearInterval(interval);
    };
  }, []);

  // Close when clicking outside
  useEffect(() => {
    function handleClickOutside(event) {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setOpen(false);
      }
    }

    if (open) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [open]);

  const handleMarkAllRead = async () => {
    setLoading(true);
    try {
      await markAllNotificationsRead();
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: 1 })));
      setUnreadCount(0);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleNotificationClick = async (notif) => {
    if (!notif.is_read) {
      try {
        await markNotificationRead(notif.id);
        setNotifications((prev) =>
          prev.map((n) => (n.id === notif.id ? { ...n, is_read: 1 } : n))
        );
        setUnreadCount((c) => Math.max(0, c - 1));
      } catch (err) {
        console.error(err);
      }
    }

    setOpen(false);
    navigate(getDestination(notif));
  };

  const filteredNotifications = notifications.filter((n) =>
    filter === "unread" ? !n.is_read : true
  );

  return (
    <div className={`notification-bell-container ${className}`} ref={containerRef}>
      <button
        type="button"
        className={`notification-bell-btn ${open ? "active" : ""}`}
        onClick={() => setOpen(!open)}
        aria-label={`Notifications ${unreadCount > 0 ? `(${unreadCount} unread)` : ""}`}
        title="Notifications"
        aria-expanded={open}
        aria-haspopup="true"
      >
        <FaBell />
        {unreadCount > 0 && (
          <span className="notification-unread-badge" aria-hidden="true">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="notification-dropdown">
          <header className="notification-dropdown-header">
            <div className="notif-header-title">
              <h3>Notifications</h3>
              {unreadCount > 0 && (
                <span className="notif-count-pill">{unreadCount} new</span>
              )}
            </div>

            {unreadCount > 0 && (
              <button
                type="button"
                className="notif-mark-all-btn"
                onClick={handleMarkAllRead}
                disabled={loading}
                title="Mark all as read"
              >
                <FaCheckDouble />
                <span>Mark all read</span>
              </button>
            )}
          </header>

          <div className="notification-dropdown-tabs">
            <button
              type="button"
              className={`notif-tab ${filter === "all" ? "active" : ""}`}
              onClick={() => setFilter("all")}
            >
              All ({notifications.length})
            </button>
            <button
              type="button"
              className={`notif-tab ${filter === "unread" ? "active" : ""}`}
              onClick={() => setFilter("unread")}
            >
              Unread ({unreadCount})
            </button>
          </div>

          <div className="notification-list">
            {filteredNotifications.length === 0 ? (
              <div className="notification-empty-state">
                <FaCheck className="notif-empty-icon" />
                <p>
                  {filter === "unread"
                    ? "You're all caught up! No unread notifications."
                    : "No notifications detected yet."}
                </p>
                <small>SubSense will notify you of renewals, leaks, and price changes.</small>
              </div>
            ) : (
              filteredNotifications.map((n) => (
                <article
                  key={n.id}
                  className={`notification-item ${!n.is_read ? "unread" : "read"} severity-${n.severity || "info"}`}
                  onClick={() => handleNotificationClick(n)}
                >
                  <div className="notification-icon-wrapper">
                    {getNotificationIcon(n.type)}
                  </div>

                  <div className="notification-content">
                    <div className="notif-title-row">
                      <strong className="notification-title">{n.title}</strong>
                      <span className="notification-time">
                        {formatRelativeTime(n.created_at)}
                      </span>
                    </div>

                    <p className="notification-message">{n.message}</p>

                    <div className="notification-meta">
                      <span className={`notification-pill pill-${n.severity || "info"}`}>
                        {n.type.replace(/_/g, " ")}
                      </span>
                      {!n.is_read && <span className="notification-unread-dot" />}
                    </div>
                  </div>
                </article>
              ))
            )}
          </div>

          <footer className="notification-dropdown-footer">
            <button
              type="button"
              className="notif-view-all-link"
              onClick={() => {
                setOpen(false);
                navigate("/notifications");
              }}
            >
              <span>View all notifications in full page</span>
              <span className="notif-arrow">→</span>
            </button>
          </footer>
        </div>
      )}
    </div>
  );
}
