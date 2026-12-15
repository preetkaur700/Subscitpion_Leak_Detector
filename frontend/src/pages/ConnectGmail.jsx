import { useState, useEffect } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  FaGoogle,
  FaExclamationTriangle,
  FaCheckCircle,
  FaSyncAlt,
  FaArrowRight,
  FaShieldAlt,
  FaReceipt,
  FaLock,
  FaBolt,
  FaEnvelope,
  FaFileInvoiceDollar,
  FaLightbulb,
} from "react-icons/fa";
import Navbar from "../components/Navbar";
import "../styles/register.css";
import {
  startGmailConnection,
  getGmailStatus,
  syncGmailSubscriptions,
} from "../services/gmailApi";
import { restoreSession } from "../services/apiClient";
import ReceiptUploadModal from "../components/onboarding/ReceiptUploadModal";

export default function ConnectGmail() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [connecting, setConnecting] = useState(false);
  const [isReceiptModalOpen, setIsReceiptModalOpen] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [statusLoading, setStatusLoading] = useState(true);
  const [gmailStatus, setGmailStatus] = useState(null);
  const [errorMessage, setErrorMessage] = useState("");
  const [successMessage, setSuccessMessage] = useState("");

  useEffect(() => {
    let isMounted = true;

    async function checkSessionAndStatus() {
      try {
        const activeToken = await restoreSession();
        if (!activeToken) {
          if (isMounted) navigate("/login", { replace: true });
          return;
        }

        const status = await getGmailStatus();
        const activeAccount = status?.active_account || status?.email || null;
        if (isMounted) {
          setGmailStatus(status);
          if (status?.connected && activeAccount) {
            sessionStorage.removeItem("subsense-gmail-connect-pending");
            localStorage.setItem("subsense-selected-account", activeAccount);
            window.dispatchEvent(new Event("subsense-account-changed"));
          }
        }
      } catch {
        if (isMounted) {
          setGmailStatus({ connected: false });
        }
      } finally {
        if (isMounted) {
          setStatusLoading(false);
        }
      }
    }

    checkSessionAndStatus();

    const errorParam = searchParams.get("error");
    if (errorParam === "consent_required") {
      setErrorMessage(
        "Permissions needed: Please grant read-only permission so SubSense can scan for subscription receipts and payments."
      );
    } else if (errorParam === "access_denied" || errorParam === "cancelled") {
      setErrorMessage(
        "Gmail authorization was cancelled or access was denied. If using a test account, make sure to click 'Advanced' → 'Go to SubSense AI (unsafe)' on Google's verification screen, and ensure the Gmail permission checkbox is selected."
      );
    } else if (
      errorParam === "missing_state" ||
      errorParam === "invalid_state" ||
      errorParam === "session_expired"
    ) {
      setErrorMessage(
        "Your authorization session expired. Click 'Connect with Gmail' below to start a fresh authorization."
      );
    } else if (errorParam === "auth_expired") {
      setErrorMessage("Reconnect Gmail to resume syncing subscriptions and payments.");
    } else if (errorParam === "google_auth_failed") {
      setErrorMessage("Google authorization failed or was refused. Please try connecting again.");
    } else if (errorParam) {
      setErrorMessage("We couldn't connect Gmail right now. Please try again or skip to dashboard.");
    }
  }, [navigate, searchParams]);

  const connect = async (options = {}) => {
    try {
      setConnecting(true);
      setErrorMessage("");
      setSuccessMessage("");
      const isReconnect =
        options.reconnect ||
        searchParams.get("reconnect") === "true" ||
        searchParams.get("error") === "consent_required";

      const { authorizationUrl } = await startGmailConnection({
        reconnect: isReconnect,
        prompt: "select_account consent",
      });
      window.location.assign(authorizationUrl);
    } catch (error) {
      setErrorMessage(error.message || "Failed to start Gmail connection.");
      setConnecting(false);
    }
  };

  const handleManualScan = async () => {
    try {
      setSyncing(true);
      setErrorMessage("");
      setSuccessMessage("");
      const result = await syncGmailSubscriptions();
      const detected =
        result?.payments_detected ?? result?.data?.payments_detected ?? 0;
      setSuccessMessage(
        `Scan complete! Detected ${detected} subscription & payment record(s). Moving to dashboard...`
      );
      const updatedStatus = await getGmailStatus();
      setGmailStatus(updatedStatus);
      setTimeout(() => navigate("/dashboard"), 1500);
    } catch (error) {
      setErrorMessage(error.message || "Failed to scan Gmail payments.");
    } finally {
      setSyncing(false);
    }
  };

  const handleSkipNow = () => {
    localStorage.removeItem("subsense-selected-account");
    navigate("/dashboard");
  };

  return (
    <div className="register-page register-theme-light connect-gmail-page">
      <Navbar />
      <div className="signup-background" aria-hidden="true">
        <span className="reg-bg-orb reg-bg-orb-1" />
        <span className="reg-bg-orb reg-bg-orb-2" />
      </div>

      <div className="register-container connect-gmail-container">
        <div className="signup-card connect-gmail-card">
          {statusLoading ? (
            <div className="connect-loading-box">
              <div className="connect-loading-spinner" />
              <p>Checking connection status...</p>
            </div>
          ) : gmailStatus?.connected ? (
            /* Connected state: Gmail already connected */
            <>
              <div id="gmail-status-badge" className="gmail-status-badge">
                <FaCheckCircle aria-hidden="true" />
                <span>Gmail Connected &amp; Active</span>
              </div>

              <h1>Gmail is Connected</h1>
              <p className="signup-subtitle connect-gmail-subtitle">
                SubSense AI is connected to your Gmail inbox to automatically fetch
                your recurring subscriptions and payments.
              </p>

              {/* Connected Account Details Box */}
              <div className="connected-inbox-box">
                <div className="connected-inbox-header">
                  <span className="connected-inbox-icon" aria-hidden="true">
                    <FaEnvelope />
                  </span>
                  <div>
                    <div className="connected-inbox-label">
                      Connected Gmail Inbox
                    </div>
                    <div id="connected-email-display" className="connected-inbox-email">
                      {gmailStatus.active_account ||
                        gmailStatus.email ||
                        gmailStatus.gmail_email ||
                        "Connected Gmail"}
                    </div>
                    {gmailStatus.last_synced_at && (
                      <div className="connected-inbox-synced">
                        Last scanned:{" "}
                        {new Date(gmailStatus.last_synced_at).toLocaleString()}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Success Alert */}
              {successMessage && (
                <div
                  className="auth-alert success"
                  style={{ marginBottom: "16px" }}
                >
                  <span>{successMessage}</span>
                </div>
              )}

              {/* Error Alert */}
              {errorMessage && (
                <div
                  className="auth-alert error"
                  style={{ marginBottom: "16px" }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                    }}
                  >
                    <FaExclamationTriangle />
                    <span>{errorMessage}</span>
                  </div>
                </div>
              )}

              {/* Primary Action: Move to Dashboard */}
              <button
                id="move-to-dashboard-btn"
                type="button"
                className="signup-btn connect-primary-btn"
                onClick={() => navigate("/dashboard")}
              >
                <span>Move to Dashboard</span>
                <FaArrowRight aria-hidden="true" />
              </button>

              {/* Secondary Action: Scan Subscriptions & Payments Now */}
              <button
                id="scan-subscriptions-btn"
                type="button"
                className="google-signup-btn connect-outline-btn"
                onClick={handleManualScan}
                disabled={syncing}
              >
                <FaSyncAlt
                  className="connect-btn-icon"
                  style={
                    syncing
                      ? { animation: "spin 0.8s linear infinite" }
                      : undefined
                  }
                  aria-hidden="true"
                />
                <span>
                  {syncing
                    ? "Scanning Receipts..."
                    : "Scan Subscriptions & Payments"}
                </span>
              </button>

              {/* Optional: Also allow uploading receipts even if Gmail is connected */}
              <button
                id="connected-upload-receipt-btn"
                type="button"
                className="google-signup-btn connect-lavender-btn"
                onClick={() => setIsReceiptModalOpen(true)}
              >
                <FaFileInvoiceDollar className="connect-btn-icon" aria-hidden="true" />
                <span>Upload an Invoice or Receipt</span>
              </button>

              {/* Reconnect Option */}
              <button
                id="reconnect-gmail-btn"
                type="button"
                className="connect-reconnect-link"
                onClick={() => connect({ reconnect: true })}
                disabled={connecting}
              >
                {connecting
                  ? "Opening Google..."
                  : "Connect another or reconnect Gmail account"}
              </button>
            </>
          ) : (
            /* ============================================================== */
            /* 3 ONBOARDING OPTIONS: Connect Gmail | Upload Receipt | Skip    */
            /* ============================================================== */
            <>
              <div id="onboarding-badge" className="onboarding-pill-badge">
                <FaShieldAlt aria-hidden="true" />
                <span>Subscriptions &amp; Renewals Tracker</span>
              </div>

              <h1>Take Control of Your Subscriptions</h1>
              <p className="signup-subtitle connect-gmail-subtitle">
                Choose how you want to find and track your recurring payments. You can change your approach or add subscriptions later.
              </p>

              {errorMessage && (
                <div
                  className="auth-alert error"
                  style={{ marginBottom: "16px" }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                    }}
                  >
                    <FaExclamationTriangle />
                    <span>{errorMessage}</span>
                  </div>
                </div>
              )}

              <div className="onboarding-options-stack">
                {/* -------------------------------------------------------- */}
                {/* OPTION 1: CONNECT GMAIL                                  */}
                {/* -------------------------------------------------------- */}
                <div className="onboarding-option-card" id="option-connect-gmail">
                  <div className="onboarding-card-header">
                    <div className="onboarding-card-icon gmail" aria-hidden="true">
                      <FaGoogle />
                    </div>
                    <div className="onboarding-card-text">
                      <div className="onboarding-card-title-row">
                        <span className="onboarding-card-title">Connect Gmail</span>
                        <span className="onboarding-card-badge popular">Fastest & Automated</span>
                      </div>
                      <p className="onboarding-card-desc">
                        SubSense AI can search authorized emails for subscription receipts, billing notifications, and renewal information.
                      </p>
                      <div className="onboarding-card-meta">
                        🔒 Read-only access to billing emails only. Detection depends on email format and is not guaranteed for every service.
                      </div>
                    </div>
                  </div>
                  <div className="onboarding-card-action">
                    <button
                      id="connect-gmail-btn"
                      type="button"
                      className="onboarding-btn gmail-btn"
                      onClick={() => connect({ reconnect: false })}
                      disabled={connecting}
                      aria-label="Connect your Gmail account to scan subscriptions"
                    >
                      <FaGoogle />
                      <span>{connecting ? "Connecting..." : "Connect Gmail"}</span>
                    </button>
                  </div>
                </div>

                {/* -------------------------------------------------------- */}
                {/* OPTION 2: UPLOAD A RECEIPT                              */}
                {/* -------------------------------------------------------- */}
                <div className="onboarding-option-card" id="option-upload-receipt">
                  <div className="onboarding-card-header">
                    <div className="onboarding-card-icon receipt" aria-hidden="true">
                      <FaFileInvoiceDollar />
                    </div>
                    <div className="onboarding-card-text">
                      <div className="onboarding-card-title-row">
                        <span className="onboarding-card-title">Upload a Receipt</span>
                        <span className="onboarding-card-badge new">PDF, JPG, PNG (≤5MB)</span>
                      </div>
                      <p className="onboarding-card-desc">
                        Import an invoice, payment receipt, or renewal confirmation document to extract subscription details automatically.
                      </p>
                      <div className="onboarding-card-meta">
                        📄 Extracts merchant, amount, dates, and frequency. You can review and edit every detail before saving.
                      </div>
                    </div>
                  </div>
                  <div className="onboarding-card-action">
                    <button
                      id="upload-receipt-btn"
                      type="button"
                      className="onboarding-btn receipt-btn"
                      onClick={() => setIsReceiptModalOpen(true)}
                      aria-label="Upload a subscription receipt or invoice"
                    >
                      <FaFileInvoiceDollar />
                      <span>Upload Receipt</span>
                    </button>
                  </div>
                </div>

                {/* -------------------------------------------------------- */}
                {/* OPTION 3: SKIP FOR NOW                                  */}
                {/* -------------------------------------------------------- */}
                <div className="onboarding-option-card" id="option-skip-now">
                  <div className="onboarding-card-header">
                    <div className="onboarding-card-icon manual" aria-hidden="true">
                      <FaArrowRight />
                    </div>
                    <div className="onboarding-card-text">
                      <div className="onboarding-card-title-row">
                        <span className="onboarding-card-title">Skip for Now</span>
                        <span className="onboarding-card-badge quick">Manual Setup</span>
                      </div>
                      <p className="onboarding-card-desc">
                        Start with an empty dashboard and add subscriptions whenever you want. You can connect services later.
                      </p>
                      <div className="onboarding-card-meta">
                        ⚡ Full access to manual subscription tracking, payment monitoring, budget breakdown, and renewal reminders.
                      </div>
                    </div>
                  </div>
                  <div className="onboarding-card-action">
                    <button
                      id="skip-to-dashboard-btn"
                      type="button"
                      className="onboarding-btn skip-btn"
                      onClick={handleSkipNow}
                      aria-label="Skip onboarding and proceed to dashboard"
                    >
                      <span>Go to Dashboard</span>
                      <FaArrowRight style={{ fontSize: "12px" }} />
                    </button>
                  </div>
                </div>
              </div>

              {/* Secondary Note */}
              <div className="onboarding-secondary-note">
                <FaLightbulb className="onboarding-tip-icon" aria-hidden="true" />
                <span>
                  <strong>Tip:</strong> You can also add subscriptions manually at any time.
                </span>
              </div>
            </>
          )}
        </div>

        {/* Right Information Card */}
        <div className="signup-info-card connect-security-card">
          <div className="info-card-header">
            <h2>Bank-Grade Security &amp; Privacy</h2>
          </div>

          <div className="signup-feature-grid">
            <div className="signup-feature-item">
              <span className="feature-icon-badge" aria-hidden="true">
                <FaSyncAlt />
              </span>
              <h3>Recurring Subscriptions</h3>
              <p>
                Auto-tracks Netflix, Spotify, AWS, ChatGPT, Adobe, gym memberships &amp; recurring SaaS.
              </p>
            </div>
            <div className="signup-feature-item">
              <span className="feature-icon-badge" aria-hidden="true">
                <FaReceipt />
              </span>
              <h3>Payment Tracking</h3>
              <p>
                Detects software licenses, annual renewals, invoices, and unexpected price spikes.
              </p>
            </div>
            <div className="signup-feature-item">
              <span className="feature-icon-badge" aria-hidden="true">
                <FaLock />
              </span>
              <h3>Read-Only Security</h3>
              <p>
                Bank-level OAuth 2.0 with restricted read-only receipt access.
              </p>
            </div>
            <div className="signup-feature-item">
              <span className="feature-icon-badge" aria-hidden="true">
                <FaBolt />
              </span>
              <h3>Leak Detection</h3>
              <p>
                Alerts you before trials end so you never pay for forgotten subscriptions.
              </p>
            </div>
          </div>

          <hr />

          <ul className="connect-security-list">
            <li>Google OAuth 2.0 handles authorization securely.</li>
            <li>We never see personal emails or ask for your password.</li>
            <li>Connect with Gmail or click Skip now to move to your dashboard.</li>
          </ul>
        </div>
      </div>

      <ReceiptUploadModal
        isOpen={isReceiptModalOpen}
        onClose={() => setIsReceiptModalOpen(false)}
        onSaved={() => navigate("/dashboard")}
      />

      <style>{`
        @keyframes spin {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
      `}</style>
    </div>
  );
}
