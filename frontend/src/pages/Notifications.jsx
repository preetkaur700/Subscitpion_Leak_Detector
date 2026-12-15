import { useEffect, useState } from "react";
import { useNavigate, useOutletContext } from "react-router-dom";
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
  FaTrashAlt,
} from "react-icons/fa";
import {
  deleteNotificationApi,
  getNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "../services/notificationApi";
import {
  checkPushSubscription,
  subscribeToPush,
  unsubscribeFromPush,
  isPushSupported,
} from "../services/pushNotificationService";

function formatTimestamp(dateString) {
  const date = new Date(dateString);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("en-IN", {
    dateStyle: "medium",
    timeStyle: "short",
  });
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

export default function Notifications() {
  const { dashboard } = useOutletContext() || {};
  const user = dashboard?.user || {};
  const userName = user.name || user.email?.split("@")[0] || "User";
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [activeTab, setActiveTab] = useState("all");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [pushStatus, setPushStatus] = useState({
    supported: false,
    subscribed: false,
    permission: "default",
    loading: false,
  });
  const navigate = useNavigate();

  const loadData = async () => {
    try {
      setLoading(true);
      const data = await getNotifications({ limit: 100 });
      setNotifications(data.notifications || []);
      setUnreadCount(data.unread_count || 0);
    } catch (err) {
      console.error(err);
      setNotice(err.message || "Failed to load notifications.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    if (isPushSupported()) {
      checkPushSubscription()
        .then((res) => {
          setPushStatus((prev) => ({
            ...prev,
            supported: res.supported,
            subscribed: res.subscribed,
            permission: res.permission,
          }));
        })
        .catch(() => {});
    }
  }, []);

  const handleTogglePush = async () => {
    setPushStatus((prev) => ({ ...prev, loading: true }));
    try {
      if (pushStatus.subscribed) {
        await unsubscribeFromPush();
        setPushStatus((prev) => ({ ...prev, subscribed: false, loading: false }));
        setNotice("Browser push notifications disabled.");
      } else {
        await subscribeToPush();
        setPushStatus((prev) => ({
          ...prev,
          subscribed: true,
          permission: "granted",
          loading: false,
        }));
        setNotice("Browser push notifications successfully enabled!");
      }
    } catch (err) {
      setPushStatus((prev) => ({ ...prev, loading: false }));
      setNotice(err.message || "Could not update push notification settings.");
    }
  };

  const handleMarkAllRead = async () => {
    setBusy(true);
    try {
      await markAllNotificationsRead();
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: 1 })));
      setUnreadCount(0);
      setNotice("All notifications marked as read.");
      window.dispatchEvent(new Event("subsense-notifications-refresh"));
    } catch (err) {
      setNotice(err.message || "Failed to mark all as read.");
    } finally {
      setBusy(false);
    }
  };

  const handleToggleRead = async (e, notif) => {
    e.stopPropagation();
    if (notif.is_read) return;
    try {
      await markNotificationRead(notif.id);
      setNotifications((prev) =>
        prev.map((n) => (n.id === notif.id ? { ...n, is_read: 1 } : n))
      );
      setUnreadCount((c) => Math.max(0, c - 1));
      window.dispatchEvent(new Event("subsense-notifications-refresh"));
    } catch (err) {
      console.error(err);
    }
  };

  const handleDelete = async (e, id) => {
    e.stopPropagation();
    try {
      await deleteNotificationApi(id);
      setNotifications((prev) => prev.filter((n) => n.id !== id));
      window.dispatchEvent(new Event("subsense-notifications-refresh"));
    } catch (err) {
      console.error(err);
    }
  };

  const handleClickItem = async (notif) => {
    if (!notif.is_read) {
      try {
        await markNotificationRead(notif.id);
        setNotifications((prev) =>
          prev.map((n) => (n.id === notif.id ? { ...n, is_read: 1 } : n))
        );
        setUnreadCount((c) => Math.max(0, c - 1));
        window.dispatchEvent(new Event("subsense-notifications-refresh"));
      } catch (err) {
        console.error(err);
      }
    }
    navigate(getDestination(notif));
  };

  const filterTabs = [
    { id: "all", label: "All" },
    { id: "unread", label: "Unread" },
    { id: "renewals", label: "Renewals" },
    { id: "price_increase", label: "Price Alerts" },
    { id: "leak_detected", label: "Leaks" },
    { id: "unusual_payment", label: "Unusual" },
    { id: "sync_failure", label: "Sync Status" },
  ];

  const filtered = notifications.filter((n) => {
    if (activeTab === "unread") return !n.is_read;
    if (activeTab === "renewals") return n.type === "renewal_approaching";
    if (activeTab === "price_increase") return n.type === "price_increase";
    if (activeTab === "leak_detected") return n.type === "leak_detected";
    if (activeTab === "unusual_payment") return n.type === "unusual_payment";
    if (activeTab === "sync_failure") return n.type === "sync_failure";
    return true;
  });

  return (
    <section className="dashboard-section notifications-page">
      <header className="notifications-header">
        <div>
          <p className="notifications-kicker">NOTIFICATION CENTER</p>
          <h1>Alerts &amp; Intelligence</h1>
          <span>
            Keep track of renewal warnings, price hikes, potential subscription leaks,
            and background sync diagnostics.
          </span>
        </div>

        <div className="dashboard-user-actions">
          {unreadCount > 0 && (
            <button
              type="button"
              className="settings-primary notif-page-action-btn"
              onClick={handleMarkAllRead}
              disabled={busy}
            >
              <FaCheckDouble />
              <span>Mark all as read</span>
            </button>
          )}
          <div className="dashboard-user" title={user.email || userName}>
            <i className="dashboard-user-avatar">
              {user.profile_picture ? (
                <img
                  src={user.profile_picture}
                  alt=""
                  referrerPolicy="no-referrer"
                />
              ) : (
                userName.charAt(0).toUpperCase()
              )}
            </i>
            <span>{userName}</span>
          </div>
        </div>
      </header>

      {notice && <p className="settings-notice">{notice}</p>}

      {/* Browser Push Status Card */}
      {pushStatus.supported && (
        <div
          className="settings-card push-status-card"
          style={{
            marginBottom: "1.25rem",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "1rem",
            padding: "1rem 1.25rem",
            background: "var(--dash-surface, #FFFFFF)",
            border: "1px solid var(--dash-border, #E9DDFB)",
            borderRadius: "14px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "0.85rem" }}>
            <div
              style={{
                width: 38,
                height: 38,
                borderRadius: "50%",
                background: pushStatus.subscribed
                  ? "var(--dash-light-green, #ECFDF5)"
                  : "var(--dash-light-blue, #F3E8FF)",
                color: pushStatus.subscribed ? "var(--dash-success, #16A34A)" : "var(--dash-text-secondary, #8B8498)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: "1.1rem",
              }}
            >
              <FaBell />
            </div>
            <div>
              <div style={{ fontWeight: 600, fontSize: "0.95rem", color: "var(--dash-text, #171329)" }}>
                Browser Push Notifications
                <span
                  style={{
                    marginLeft: "0.5rem",
                    fontSize: "0.75rem",
                    padding: "0.15rem 0.5rem",
                    borderRadius: "9999px",
                    background: pushStatus.subscribed
                      ? "var(--dash-light-green, #ECFDF5)"
                      : pushStatus.permission === "denied"
                      ? "var(--dash-light-red, #FEF2F2)"
                      : "var(--dash-surface-muted, #F3E8FF)",
                    color: pushStatus.subscribed
                      ? "var(--dash-success, #16A34A)"
                      : pushStatus.permission === "denied"
                      ? "var(--dash-error, #DC2626)"
                      : "var(--dash-text-secondary, #8B8498)",
                  }}
                >
                  {pushStatus.subscribed
                    ? "Active"
                    : pushStatus.permission === "denied"
                    ? "Blocked in Browser"
                    : "Disabled"}
                </span>
              </div>
              <div style={{ fontSize: "0.8rem", color: "var(--dash-text-secondary, #8B8498)", marginTop: "0.2rem" }}>
                Receive real-time desktop reminders for renewal charges, price increases, and leaks.
              </div>
            </div>
          </div>
          <div>
            {pushStatus.permission === "denied" ? (
              <span style={{ fontSize: "0.8rem", color: "var(--dash-error, #DC2626)" }}>
                Unblock in browser URL lock icon
              </span>
            ) : (
              <button
                type="button"
                className={pushStatus.subscribed ? "settings-secondary" : "settings-primary"}
                onClick={handleTogglePush}
                disabled={pushStatus.loading}
                style={{ fontSize: "0.85rem", padding: "0.45rem 0.95rem" }}
              >
                {pushStatus.loading
                  ? "Updating..."
                  : pushStatus.subscribed
                  ? "Disable Push"
                  : "Enable Browser Alerts"}
              </button>
            )}
          </div>
        </div>
      )}

      {/* Filter Tabs */}
      <div className="notifications-tabs-bar">
        {filterTabs.map((tab) => {
          let count = 0;
          if (tab.id === "all") count = notifications.length;
          else if (tab.id === "unread") count = unreadCount;
          else if (tab.id === "renewals")
            count = notifications.filter((n) => n.type === "renewal_approaching").length;
          else count = notifications.filter((n) => n.type === tab.id).length;

          return (
            <button
              key={tab.id}
              type="button"
              className={`notifications-tab-pill ${activeTab === tab.id ? "active" : ""}`}
              onClick={() => setActiveTab(tab.id)}
            >
              {tab.label}
              {count > 0 && <span className="tab-pill-count">{count}</span>}
            </button>
          );
        })}
      </div>

      {/* Notification Cards List */}
      <div className="notifications-card-grid">
        {loading ? (
          <div className="notifications-empty-box">
            <p>Loading alerts...</p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="notifications-empty-box">
            <FaCheck className="notif-empty-large-icon" />
            <h3>No notifications in this category</h3>
            <p>
              {activeTab === "unread"
                ? "You have addressed all your unread notifications."
                : "No matching alerts were detected from your subscription and payment records."}
            </p>
          </div>
        ) : (
          filtered.map((n) => (
            <article
              key={n.id}
              className={`notification-page-card ${!n.is_read ? "unread" : "read"} severity-${n.severity || "info"}`}
              onClick={() => handleClickItem(n)}
            >
              <div className="notif-card-icon-col">
                {getNotificationIcon(n.type)}
              </div>

              <div className="notif-card-body">
                <div className="notif-card-topline">
                  <div className="notif-card-badge-row">
                    <span className={`notification-pill pill-${n.severity || "info"}`}>
                      {n.type.replace(/_/g, " ")}
                    </span>
                    {!n.is_read && <span className="notif-new-tag">New</span>}
                  </div>
                  <span className="notif-card-time">{formatTimestamp(n.created_at)}</span>
                </div>

                <h2 className="notif-card-title">{n.title}</h2>
                <p className="notif-card-message">{n.message}</p>

                <div className="notif-card-actions">
                  <span className="notif-action-link">
                    Review in {getDestination(n).replace("/", "")} →
                  </span>

                  <div className="notif-card-btn-group">
                    {!n.is_read && (
                      <button
                        type="button"
                        className="notif-sub-btn"
                        onClick={(e) => handleToggleRead(e, n)}
                        title="Mark as read"
                      >
                        <FaCheck /> Mark read
                      </button>
                    )}
                    <button
                      type="button"
                      className="notif-sub-btn-danger"
                      onClick={(e) => handleDelete(e, n.id)}
                      title="Dismiss notification"
                    >
                      <FaTrashAlt />
                    </button>
                  </div>
                </div>
              </div>
            </article>
          ))
        )}
      </div>
    </section>
  );
}
