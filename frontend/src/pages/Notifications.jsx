import { useEffect, useRef, useState } from "react";
import { useNavigate, useOutletContext } from "react-router-dom";
import {
  FaBell,
  FaCalendarAlt,
  FaChartLine,
  FaCheck,
  FaCheckDouble,
  FaCreditCard,
  FaDesktop,
  FaExclamationTriangle,
  FaPlusCircle,
  FaSyncAlt,
  FaTrashAlt,
} from "react-icons/fa";
import { FiArrowRight } from "react-icons/fi";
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
  getBrowserPermission,
} from "../services/pushNotificationService";
import PageHeader from "../components/dashboard/PageHeader";
import CurrencySelector from "../components/dashboard/CurrencySelector";
import NotificationBell from "../components/dashboard/NotificationBell";
import { FiChevronDown, FiLogOut, FiSettings } from "react-icons/fi";
import { logoutUser } from "../services/authApi";
import "../styles/notifications.css";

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
      return "/settings?tab=integrations";
    default:
      return "/dashboard";
  }
}

function getActionLabel(type) {
  return ({
    renewal_approaching: "Manage subscription",
    new_subscription: "Review in subscriptions",
    price_increase: "View details",
    leak_detected: "Review in insights",
    unusual_payment: "View payment",
    sync_failure: "Review integrations",
  })[type] || "View dashboard";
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
  const { dashboard, selectedCurrency, onSelectCurrency, onToggleSidebar } = useOutletContext() || {};
  const user = dashboard?.user || {};
  const userName = user.name || user.email?.split("@")[0] || "User";
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [activeTab, setActiveTab] = useState("all");
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [useResponsiveHeader, setUseResponsiveHeader] = useState(() => typeof window !== "undefined" && window.innerWidth <= 1024);
  const [notice, setNotice] = useState("");
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const profileDropdownRef = useRef(null);
  const [pushStatus, setPushStatus] = useState({
    supported: isPushSupported(),
    subscribed: false,
    permission: "default",
    loading: false,
  });
  const navigate = useNavigate();

  useEffect(() => {
    if (!profileMenuOpen) return undefined;
    const closeOnOutsideClick = (event) => {
      if (profileDropdownRef.current && !profileDropdownRef.current.contains(event.target)) setProfileMenuOpen(false);
    };
    const closeOnEscape = (event) => {
      if (event.key === "Escape") setProfileMenuOpen(false);
    };
    document.addEventListener("mousedown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("mousedown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [profileMenuOpen]);

  useEffect(() => {
    const media = window.matchMedia("(max-width: 1024px)");
    const updateHeader = (event) => setUseResponsiveHeader(event.matches);
    setUseResponsiveHeader(media.matches);
    media.addEventListener("change", updateHeader);
    return () => media.removeEventListener("change", updateHeader);
  }, []);

  const loadData = async () => {
    try {
      setLoading(true);
      setLoadError("");
      const data = await getNotifications({ limit: 100 });
      setNotifications(data.notifications || []);
      setUnreadCount(data.unread_count || 0);
    } catch (err) {
      setNotice(err.message || "Unable to mark this notification as read.");
      setLoadError(err.message || "Failed to load notifications.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
    checkPushSubscription()
      .then((res) => setPushStatus((prev) => ({ ...prev, supported: res.supported, subscribed: res.subscribed, permission: res.permission || getBrowserPermission() })))
      .catch(() => setPushStatus((prev) => ({ ...prev, supported: isPushSupported(), permission: getBrowserPermission() })));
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
      setPushStatus((prev) => ({ ...prev, loading: false, permission: getBrowserPermission() }));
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
      const deletedNotification = notifications.find((item) => item.id === id);
      setNotifications((prev) => prev.filter((n) => n.id !== id));
      if (deletedNotification && !deletedNotification.is_read) setUnreadCount((count) => Math.max(0, count - 1));
      setNotice("Notification dismissed.");
      window.dispatchEvent(new Event("subsense-notifications-refresh"));
    } catch (err) {
      setNotice(err.message || "Unable to dismiss this notification.");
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
        setNotice(err.message || "Unable to mark this notification as read.");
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
          <div className="notifications-title-row"><span className="notifications-heading-icon"><FaBell aria-hidden="true" /></span><div><h1>Alerts &amp; Intelligence</h1><span className="notifications-description">Keep track of renewal warnings, price hikes, potential subscription leaks, and background sync diagnostics.</span></div></div>
        </div>
        <div className="dashboard-user-actions">
          {unreadCount > 0 && (
            <button type="button" className="settings-primary notif-page-action-btn" onClick={handleMarkAllRead} disabled={busy}>
              <FaCheckDouble /><span>Mark all as read</span>
            </button>
          )}
          <div className="header-profile-dropdown-wrap notifications-profile" ref={profileDropdownRef}>
            <button type="button" className="header-user-pill" onClick={() => setProfileMenuOpen((open) => !open)} aria-expanded={profileMenuOpen} aria-haspopup="menu" title={user.email || userName} aria-label={`Account menu for ${userName}`}>
              <span className="header-user-avatar" aria-hidden="true">{user.profile_picture ? <img src={user.profile_picture} alt="" referrerPolicy="no-referrer" /> : userName.charAt(0).toUpperCase()}</span>
              <span className="header-user-name">{userName}</span><FiChevronDown className="header-user-caret" aria-hidden="true" />
            </button>
            {profileMenuOpen && <div className="header-user-menu" role="menu">
              <div className="header-user-menu-info"><strong>{userName}</strong>{user.email && <span>{user.email}</span>}</div>
              <button type="button" role="menuitem" className="header-user-menu-item" onClick={() => { setProfileMenuOpen(false); navigate("/settings?tab=account"); }}><FiSettings aria-hidden="true" /><span>Profile settings</span></button>
              <button type="button" role="menuitem" className="header-user-menu-item is-danger" onClick={() => { setProfileMenuOpen(false); logoutUser(); }}><FiLogOut aria-hidden="true" /><span>Logout</span></button>
            </div>}
          </div>
        </div>
      </header>

      {useResponsiveHeader && <PageHeader title="Notifications" subtitle="Renewal warnings, price changes, subscription alerts, and sync updates." Icon={FaBell} onToggleSidebar={onToggleSidebar} className="notifications-responsive-header" controlsClassName="notifications-header-controls">
          <CurrencySelector currentCurrency={selectedCurrency} onCurrencyChange={onSelectCurrency} />
          <NotificationBell />
      </PageHeader>}

      {notice && <p className="settings-notice" role="status">{notice}</p>}

      {/* Browser Push Status Card */}
      <div
          className="settings-card push-status-card notifications-push-card"
        >
          <div className="notifications-push-copy">
            <span className="notifications-push-icon"><FaDesktop aria-hidden="true" /></span>
            <div><h2>Browser Push Notifications <span className={`notifications-push-status ${pushStatus.subscribed ? "is-enabled" : pushStatus.permission === "denied" ? "is-blocked" : "is-disabled"}`}>{pushStatus.subscribed ? "Enabled" : pushStatus.permission === "denied" ? "Blocked" : "Disabled"}</span></h2>
              <p>Receive real-time desktop reminders for renewal charges, price increases, and leaks.</p>
              {!pushStatus.supported && <small>Browser alerts are not supported by this browser.</small>}
              {pushStatus.permission === "denied" && <small>Allow notifications for this site in your browser settings to enable alerts.</small>}
            </div>
          </div>
          <div className="notifications-push-action">
            {pushStatus.permission === "denied" ? <span className="notifications-push-hint">Change permission in browser settings</span> : <button type="button" className={pushStatus.subscribed ? "settings-secondary" : "settings-primary"} onClick={handleTogglePush} disabled={pushStatus.loading || !pushStatus.supported}>{pushStatus.loading ? "Updating..." : pushStatus.subscribed ? "Disable Browser Alerts" : "Enable Browser Alerts"}</button>}
          </div>
        </div>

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
              <span className="tab-pill-count">{count}</span>
            </button>
          );
        })}
      </div>

      {/* Notification Cards List */}
      <div className="notifications-card-grid" aria-live="polite">
        {loading ? (
          <div className="notifications-empty-box">
            <p>Loading alerts...</p>
          </div>
        ) : loadError ? (
          <div className="notifications-empty-box notifications-error-state" role="alert">
            <FaExclamationTriangle className="notif-empty-large-icon" />
            <h3>Notifications couldn’t be loaded</h3>
            <p>{loadError}</p>
            <button type="button" className="settings-primary" onClick={loadData}>Try again</button>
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
              onKeyDown={(event) => { if ((event.key === "Enter" || event.key === " ") && !event.target.closest("button")) { event.preventDefault(); handleClickItem(n); } }}
              role="group"
              tabIndex={0}
              aria-label={`${n.title}. ${getActionLabel(n.type)}.`}
            >
              <div className="notif-card-icon-col">
                {getNotificationIcon(n.type)}
              </div>

              <div className="notif-card-body">
                <div className="notif-card-topline">
                  <div className="notif-card-badge-row">
                    <span className={`notification-pill pill-${n.severity || "info"}`}>
                      {(n.type || "notification").replace(/_/g, " ")}
                    </span>
                    {!n.is_read && <span className="notif-new-tag">New</span>}
                  </div>
                </div>

                <h2 className="notif-card-title">{n.title}</h2>
                <p className="notif-card-message">{n.message}</p>

                <div className="notif-card-actions">
                  <button type="button" className="notif-action-link" onClick={(event) => { event.stopPropagation(); handleClickItem(n); }}>{getActionLabel(n.type)} <FiArrowRight aria-hidden="true" /></button>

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
                  </div>
                </div>
              </div>
              <aside className="notif-card-side">
                <div className="notif-card-time-row"><span className="notif-card-time">{formatTimestamp(n.created_at)}</span>{!n.is_read && <i className="notif-unread-dot" aria-label="Unread" />}</div>
                <button type="button" className="notif-sub-btn-danger" onClick={(event) => handleDelete(event, n.id)} title="Dismiss notification" aria-label={`Dismiss ${n.title}`}><FaTrashAlt /></button>
              </aside>
            </article>
          ))
        )}
      </div>
    </section>
  );
}
