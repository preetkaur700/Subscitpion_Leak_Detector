import { useCallback, useEffect, useState } from "react";
import { Outlet, useLocation } from "react-router-dom";
import {
  FaBars,
  FaExclamationTriangle,
  FaLock,
  FaRedo,
  FaShieldAlt,
} from "react-icons/fa";
import Sidebar from "../components/dashboard/Sidebar";
import DashboardHeader from "../components/dashboard/DashboardHeader";
import MobileBottomNav from "../components/dashboard/MobileBottomNav";
import BrandLogo from "../components/BrandLogo";
import { selectGmailAccount } from "../services/gmailApi";
import { getDashboard } from "../services/dashboardApi";
import { restoreSession } from "../services/apiClient";
import { useCurrency } from "../context/CurrencyContext";
import { useTheme } from "../context/ThemeContext";
import "../styles/dashboard.css";
import "../styles/dashboard-light.css";
import "../styles/insights.css";
import "../styles/mobileDashboard.css";

const PAGE_TITLES = {
  "/dashboard": "Dashboard",
  "/payments": "Payments",
  "/subscriptions": "Subscriptions",
  "/analytics": "Analytics",
  "/insights": "AI Insights",
  "/settings": "Settings",
  "/notifications": "Notifications",
};

export default function Dashboard() {
  const { baseCurrency, changeCurrency } = useCurrency();
  const { theme } = useTheme();
  const [dashboard, setDashboard] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 1025 : true
  );
  const [density, setDensity] = useState("Comfortable");
  const [selectedAccount, setSelectedAccount] = useState(
    () => localStorage.getItem("subsense-selected-account") || null
  );
  const [reloadTrigger, setReloadTrigger] = useState(0);
  const location = useLocation();

  const refreshDashboard = useCallback(() => {
    setReloadTrigger((prev) => prev + 1);
  }, []);

  const handleCurrencyChange = useCallback((newCurrency) => {
    changeCurrency(newCurrency);
    setReloadTrigger((prev) => prev + 1);
  }, [changeCurrency]);

  useEffect(() => {
    let ignore = false;
    const controller = new AbortController();

    async function loadDashboardData() {
      // Only show full loading card on initial mount when dashboard is null
      if (!dashboard) {
        setLoading(true);
      }
      setError(null);

      try {
        // 1. Ensure user session is verified/restored before calling getDashboard
        const activeToken = await restoreSession();
        if (!activeToken) {
          if (!ignore) {
            setError({
              status: 401,
              code: "SESSION_EXPIRED",
              message: "Your session has expired or you are not signed in.",
            });
            setLoading(false);
          }
          return;
        }

        // 2. Fetch dashboard data with cancellation and live FX base currency support
        const connectPending = sessionStorage.getItem("subsense-gmail-connect-pending") === "1";
        const effectiveRequestedAccount = connectPending ? null : selectedAccount;
        const activeCurrency = baseCurrency || "INR";
        const data = await getDashboard(effectiveRequestedAccount, {
          signal: controller.signal,
          baseCurrency: activeCurrency,
        });

        if (!ignore) {
          setDashboard(data);
          setError(null);

          if (connectPending && data.active_account) {
            sessionStorage.removeItem("subsense-gmail-connect-pending");
            localStorage.setItem("subsense-selected-account", data.active_account);
            setSelectedAccount(data.active_account);
          } else if (selectedAccount && selectedAccount !== "all") {
            // Clean up stale selectedAccount if not present in available_accounts
            const isAvailable = data.available_accounts?.some(
              (acc) => acc.email?.toLowerCase() === selectedAccount.toLowerCase()
            );
            if (!isAvailable) {
              const fallbackAcc = data.active_account || null;
              setSelectedAccount(fallbackAcc);
              if (fallbackAcc) localStorage.setItem("subsense-selected-account", fallbackAcc);
              else localStorage.removeItem("subsense-selected-account");
            }
          }
        }
      } catch (err) {
        // Ignore aborted requests caused by React StrictMode remount or account switch
        if (err.name === "AbortError" || ignore) {
          return;
        }

        console.error("Dashboard data load error:", err);

        if (!ignore) {
          setError({
            status: err.status || (err.message?.includes("Failed to fetch") ? 0 : 500),
            code: err.code || "FETCH_FAILED",
            message:
              err.message ||
              "Unable to connect to the SubSense AI server. Please check your connection.",
            data: err.data,
          });
        }
      } finally {
        if (!ignore) {
          setLoading(false);
        }
      }
    }

    loadDashboardData();

    // Controlled live polling: automatically refresh dashboard every 30s when tab is active
    const pollInterval = setInterval(() => {
      if (document.visibilityState === "visible") {
        setReloadTrigger((prev) => prev + 1);
      }
    }, 30000);

    const handleWindowFocus = () => {
      setReloadTrigger((prev) => prev + 1);
    };
    window.addEventListener("focus", handleWindowFocus);

    const applyDensity = () => {
      try {
        const saved = JSON.parse(
          localStorage.getItem("subsense-settings") || "{}"
        );
        setDensity(saved.density || "Comfortable");
      } catch {
        setDensity("Comfortable");
      }
    };
    applyDensity();
    window.addEventListener("subsense-settings-changed", applyDensity);

    const syncSelectedAccountFromStorage = () => {
      const next = localStorage.getItem("subsense-selected-account") || null;
      setSelectedAccount((prev) => (prev !== next ? next : prev));
    };
    window.addEventListener("subsense-account-changed", syncSelectedAccountFromStorage);

    return () => {
      ignore = true;
      controller.abort();
      clearInterval(pollInterval);
      window.removeEventListener("focus", handleWindowFocus);
      window.removeEventListener("subsense-settings-changed", applyDensity);
      window.removeEventListener("subsense-account-changed", syncSelectedAccountFromStorage);
    };
  }, [selectedAccount, baseCurrency, reloadTrigger]);

  async function handleAccountChange(account) {
    setLoading(true);
    setDashboard(null);
    if (account && account !== "all") {
      await selectGmailAccount(account);
    }
    setSelectedAccount(account || null);
    if (account) localStorage.setItem("subsense-selected-account", account);
    else localStorage.removeItem("subsense-selected-account");
    window.dispatchEvent(new Event("subsense-account-changed"));
  }

  const handleToggleSidebar = useCallback(() => {
    if (typeof window !== "undefined" && window.innerWidth >= 1025) {
      setSidebarCollapsed((prev) => !prev);
    } else {
      setSidebarOpen((prev) => !prev);
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const mq = window.matchMedia("(min-width: 1025px)");
    const handleResize = (event) => {
      setIsDesktop(event.matches);
      if (event.matches) {
        setSidebarOpen(false);
      }
    };
    mq.addEventListener("change", handleResize);
    return () => mq.removeEventListener("change", handleResize);
  }, []);

  // --- 1. LOADING STATE ---
  if (loading) {
    return (
      <div className="dashboard-state-screen" role="status" aria-live="polite">
        <div className="dashboard-loading-card">
          <div style={{ marginBottom: "18px", display: "flex", justifyContent: "center" }}>
            <BrandLogo variant="icon" size="xl" animated={true} />
          </div>
          <h2>Loading your SubSense AI dashboard...</h2>
          <p>Verifying secure session and loading your subscription intelligence.</p>
        </div>
      </div>
    );
  }

  // --- 2. ERROR STATE (SEPARATING 401, 403, NETWORK, AND SERVER ERRORS) ---
  if (error) {
    const is401 =
      error.status === 401 ||
      error.code === "SESSION_EXPIRED" ||
      error.code === "UNAUTHORIZED";
    const is403 = error.status === 403;
    const isNetwork =
      error.status === 0 ||
      (error.message &&
        (error.message.includes("Failed to fetch") ||
          error.message.includes("network") ||
          error.message.includes("NetworkError")));

    return (
      <div className="dashboard-state-screen" role="alert">
        <div
          className={`dashboard-error-card ${
            is401 ? "dashboard-error-auth" : ""
          }`}
        >
          <div className="dashboard-error-icon" aria-hidden="true">
            {is401 ? (
              <FaLock />
            ) : is403 ? (
              <FaShieldAlt />
            ) : (
              <FaExclamationTriangle />
            )}
          </div>
          <h2>
            {is401
              ? "Session Expired"
              : is403
              ? "Access Denied"
              : isNetwork
              ? "Connection Error"
              : "Unable to Load Dashboard"}
          </h2>
          <p className="dashboard-error-message">
            {is401
              ? "Your session has expired. Please sign in again to continue managing your subscriptions."
              : is403
              ? "You do not have permission to view this subscription data."
              : isNetwork
              ? "Unable to reach the SubSense AI server. Please check your internet connection."
              : error.message ||
                "An unexpected issue occurred while retrieving your subscription data."}
          </p>
          <div className="dashboard-error-actions">
            {is401 ? (
              <button
                type="button"
                className="dashboard-primary-btn"
                onClick={() => {
                  window.location.href = "/login";
                }}
              >
                Sign In Again
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="dashboard-primary-btn"
                  onClick={refreshDashboard}
                >
                  <FaRedo className="btn-icon-spin" /> Retry
                </button>
                <button
                  type="button"
                  className="dashboard-secondary-btn"
                  onClick={() => {
                    window.location.href = "/login";
                  }}
                >
                  Go to Sign In
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  // --- 3. EMPTY STATE IS RENDERED BY DASHBOARD OUTLET (NOT AS AN ERROR) ---
  const filteredPayments = dashboard?.payment_history || [];

  const effectiveCollapsed = isDesktop && sidebarCollapsed;

  return (
    <div
      className={`dashboard ${
        theme === "dark" ? "dashboard-dark" : "dashboard-light"
      } dashboard-density-${density.toLowerCase()} ${
        effectiveCollapsed ? "dashboard-sidebar-collapsed" : ""
      }`}
    >
      <div className="dashboard-app-shell">
        <Sidebar
          isOpen={sidebarOpen}
          isCollapsed={effectiveCollapsed}
          onClose={() => setSidebarOpen(false)}
          onToggleCollapse={handleToggleSidebar}
        />
        {sidebarOpen && (
          <button
            className="sidebar-backdrop"
            aria-label="Close menu"
            onClick={() => setSidebarOpen(false)}
          />
        )}
        <main
          className={`main ${
            location.pathname === "/payments" ? "payments-main" : ""
          }`}
        >
          {!["/dashboard", "/payments", "/subscriptions", "/analytics", "/insights", "/settings", "/notifications"].includes(location.pathname) && (
            <button
              className="mobile-menu-button"
              onClick={() => setSidebarOpen(true)}
              aria-label="Open navigation menu"
            >
              <FaBars />
            </button>
          )}
          {![
            "/dashboard",
            "/payments",
            "/subscriptions",
            "/analytics",
            "/insights",
            "/settings",
            "/notifications",
          ].includes(location.pathname) && (
            <DashboardHeader
              title={PAGE_TITLES[location.pathname] || "Dashboard"}
            />
          )}
          <Outlet
            context={{
              dashboard,
              filteredPayments,
              refreshDashboard,
              selectedAccount,
              onSelectAccount: handleAccountChange,
              selectedCurrency: baseCurrency,
              onSelectCurrency: handleCurrencyChange,
              onToggleSidebar: handleToggleSidebar,
              sidebarCollapsed,
            }}
          />
        </main>
        <MobileBottomNav />
      </div>
    </div>
  );
}
