import { Link, useNavigate } from "react-router-dom";
import { useState, useEffect, useRef, useCallback } from "react";
import { forgotPassword, checkPasswordResetStatus } from "../services/authApi";
import Navbar from "../components/Navbar";
import "../styles/auth-security.css";

export default function ForgotPassword() {
  const navigate = useNavigate();

  // Retrieve any stored session reference for cross-browser recovery on page reload
  const [resetRef, setResetRef] = useState(() => {
    try {
      return sessionStorage.getItem("subsense_reset_ref") || "";
    } catch {
      return "";
    }
  });

  const [email, setEmail] = useState(() => {
    try {
      return sessionStorage.getItem("subsense_reset_email") || "";
    } catch {
      return "";
    }
  });

  const [confirmedEmail, setConfirmedEmail] = useState("");
  const [status, setStatus] = useState(() => {
    try {
      const storedRef = sessionStorage.getItem("subsense_reset_ref");
      const storedEmail = sessionStorage.getItem("subsense_reset_email");
      return storedRef || storedEmail ? "waiting" : "prompt";
    } catch {
      return "prompt";
    }
  });

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const pollIntervalRef = useRef(null);
  const pollStartTimeRef = useRef(Date.now());

  // Cleanup polling timer on unmount
  useEffect(() => {
    return () => {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }
    };
  }, []);

  // Transition handler when Browser A detects successful password reset
  const handleResetSuccess = useCallback((userEmail) => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }

    try {
      sessionStorage.removeItem("subsense_reset_ref");
      sessionStorage.removeItem("subsense_reset_email");
    } catch {
      // Ignore storage restrictions
    }

    const finalEmail = userEmail || email;
    setConfirmedEmail(finalEmail);
    setStatus("completed");
  }, [email]);

  // Polling and BroadcastChannel listener for cross-browser reset synchronization
  useEffect(() => {
    if (status !== "waiting") {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }
      return;
    }

    const activeRef = resetRef;
    const activeEmail = email.trim().toLowerCase();

    if (!activeRef && !activeEmail) {
      return;
    }

    // 1. Instantaneous update for same-profile tabs via BroadcastChannel
    let channel = null;
    try {
      if (typeof BroadcastChannel !== "undefined") {
        channel = new BroadcastChannel("subsense_auth_channel");
        channel.onmessage = (event) => {
          if (event.data?.type === "PASSWORD_RESET_COMPLETED") {
            handleResetSuccess(event.data.email);
          }
        };
      }
    } catch {
      // Ignore BroadcastChannel errors in restricted contexts
    }

    // 2. Periodic backend status polling for cross-browser / separate device profiles
    pollStartTimeRef.current = Date.now();
    const MAX_POLL_DURATION_MS = 30 * 60 * 1000; // 30 minutes

    const checkStatus = async () => {
      // Email alone is not a reset-session identifier. Without a reference,
      // wait for the same-browser BroadcastChannel signal instead of polling
      // an endpoint that cannot identify a specific reset request.
      if (!activeRef) return;

      if (Date.now() - pollStartTimeRef.current > MAX_POLL_DURATION_MS) {
        if (pollIntervalRef.current) {
          clearInterval(pollIntervalRef.current);
          pollIntervalRef.current = null;
        }
        return;
      }

      try {
        const res = await checkPasswordResetStatus(activeRef, activeEmail);
        if (res && res.completed) {
          handleResetSuccess(res.email);
        }
      } catch (err) {
        if (err.expired) {
          if (pollIntervalRef.current) {
            clearInterval(pollIntervalRef.current);
            pollIntervalRef.current = null;
          }
          try {
            sessionStorage.removeItem("subsense_reset_ref");
            sessionStorage.removeItem("subsense_reset_email");
          } catch {
            // Ignore
          }
          setError("Your password reset session has expired. Please request a new link.");
          setStatus("prompt");
        }
        // Network blips continue polling gracefully
      }
    };

    if (activeRef) {
      // Immediate initial probe
      checkStatus();

      // Poll for completion on a separate browser profile
      pollIntervalRef.current = setInterval(checkStatus, 2000);
    }

    return () => {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }
      if (channel) {
        channel.close();
      }
    };
  }, [status, resetRef, email, handleResetSuccess]);

  async function submit(e) {
    e.preventDefault();
    setError("");
    const trimmedEmail = email.trim();

    if (!trimmedEmail || !/^\S+@\S+\.\S+$/.test(trimmedEmail)) {
      setError("Please enter a valid email address.");
      return;
    }

    setBusy(true);
    try {
      const res = await forgotPassword(trimmedEmail);
      if (res?.resetRef) {
        setResetRef(res.resetRef);
        try {
          sessionStorage.setItem("subsense_reset_ref", res.resetRef);
          sessionStorage.setItem("subsense_reset_email", trimmedEmail);
        } catch {
          // Ignore storage restrictions
        }
      } else {
        try {
          sessionStorage.setItem("subsense_reset_email", trimmedEmail);
        } catch {
          // Ignore storage restrictions
        }
      }
      setStatus("waiting");
    } catch (err) {
      // Generic response to avoid email enumeration
      setStatus("waiting");
    } finally {
      setBusy(false);
    }
  }

  const handleBackToLogin = () => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
    try {
      sessionStorage.removeItem("subsense_reset_ref");
      sessionStorage.removeItem("subsense_reset_email");
    } catch {
      // Ignore
    }
    const targetEmail = confirmedEmail || email;
    const emailQuery = targetEmail ? `&email=${encodeURIComponent(targetEmail)}` : "";
    navigate(`/login?reset=true${emailQuery}`);
  };

  const handleResetSession = () => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
    try {
      sessionStorage.removeItem("subsense_reset_ref");
      sessionStorage.removeItem("subsense_reset_email");
    } catch {
      // Ignore
    }
    setResetRef("");
    setStatus("prompt");
    setError("");
  };

  return (
    <>
      <Navbar />
      <main className="security-auth" style={{ paddingTop: "80px" }}>
        <section>
          {/* STATE 1: BROWSER A DETECTS COMPLETED PASSWORD RESET */}
          {status === "completed" ? (
            <div className="verified-success-banner">
              <div className="verified-icon-circle" aria-hidden="true">✓</div>
              <h1 style={{ color: "#171329", fontSize: "26px", fontWeight: "800", marginBottom: "12px" }}>
                Password reset successfully!
              </h1>
              <p style={{ color: "#8B8498", fontSize: "14px", lineHeight: "1.6", marginBottom: "8px" }}>
                Your password has been changed successfully. You can now log in using your new password.
              </p>
              {confirmedEmail && (
                <p style={{ color: "#7C3AED", fontSize: "13px", fontWeight: "600", marginBottom: "24px" }}>
                  {confirmedEmail}
                </p>
              )}
              <button
                type="button"
                onClick={handleBackToLogin}
                style={{ width: "100%", display: "block" }}
              >
                Back to Login
              </button>
            </div>
          ) : status === "waiting" ? (
            /* STATE 2: BROWSER A WAITING FOR USER TO COMPLETE RESET IN BROWSER B / GMAIL */
            <div>
              <h1>Check your inbox</h1>
              <p style={{ color: "#7C3AED", fontWeight: 500, marginTop: "8px" }}>
                If an account exists for <b>{email}</b>, we’ve sent a password reset link.
              </p>

              <div style={{ marginTop: "16px" }}>
                <div className="verification-live-indicator">
                  <span className="live-pulse-dot" aria-hidden="true"></span>
                  <span>
                    Waiting for password reset... Open the link in your email on <strong>any device or browser profile</strong>. This page will automatically update once reset is complete.
                  </span>
                </div>

                <p className="cross-browser-hint">
                  Please check your inbox and spam folder. The link will expire in 30 minutes.
                </p>
              </div>

              <p style={{ fontSize: "12.5px", color: "#8B8498", marginTop: "16px", borderTop: "1px solid #E9DDFB", paddingTop: "12px" }}>
                Note: Accounts created via Google Sign-In do not use a separate password. You can sign in directly using Google.
              </p>

              <div style={{ marginTop: "24px", display: "flex", flexDirection: "column", gap: "10px" }}>
                <button
                  type="button"
                  onClick={handleResetSession}
                  style={{
                    background: "#FFFFFF",
                    border: "1px solid #E9DDFB",
                    color: "#171329",
                    boxShadow: "none",
                    width: "100%",
                  }}
                >
                  Try Another Email
                </button>

                <Link
                  to="/login"
                  style={{
                    background: "none",
                    boxShadow: "none",
                    color: "#7C3AED",
                    fontSize: "13.5px",
                    fontWeight: 600,
                    textAlign: "center",
                  }}
                >
                  ← Return to Login
                </Link>
              </div>
            </div>
          ) : (
            /* STATE 3: INITIAL FORGOT PASSWORD FORM */
            <form onSubmit={submit} noValidate>
              <h1>Forgot your password?</h1>
              <p>
                Enter the email address associated with your SubSense AI account, and we’ll send you a link to reset your password.
              </p>

              {error && (
                <div style={{ padding: "10px 14px", background: "#FEF2F2", border: "1px solid #FECACA", borderRadius: "8px", color: "#DC2626", fontSize: "13px" }}>
                  {error}
                </div>
              )}

              <div style={{ position: "relative" }}>
                <input
                  type="email"
                  required
                  placeholder="Email address"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  disabled={busy}
                  style={{ width: "100%", boxSizing: "border-box" }}
                />
              </div>

              <button type="submit" disabled={busy}>
                {busy ? "Sending Link..." : "Send Reset Link"}
              </button>

              <div style={{ marginTop: "8px", textAlign: "center" }}>
                <Link
                  to="/login"
                  style={{
                    background: "none",
                    boxShadow: "none",
                    color: "#7C3AED",
                    fontSize: "13.5px",
                    fontWeight: 600,
                  }}
                >
                  ← Back to Login
                </Link>
              </div>
            </form>
          )}
        </section>
      </main>
    </>
  );
}
