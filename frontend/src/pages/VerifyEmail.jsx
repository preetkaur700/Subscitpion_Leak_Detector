import { Link, useSearchParams, useNavigate } from "react-router-dom";
import { useEffect, useState, useRef, useCallback } from "react";
import {
  verifyEmail,
  resendVerification,
  checkRegistrationStatus,
  changeEmail,
} from "../services/authApi";
import Navbar from "../components/Navbar";
import "../styles/auth-security.css";

export default function VerifyEmail() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const token = params.get("token");
  const emailParam = params.get("email") || "";
  const isRegistered = params.get("registered") === "true";
  const refFromUrl = params.get("ref") || "";

  // Retrieve stored registration reference for cross-browser correlation
  const [regRef, setRegRef] = useState(() => {
    if (refFromUrl) return refFromUrl;
    try {
      return sessionStorage.getItem("subsense_reg_ref") || "";
    } catch {
      return "";
    }
  });

  const [email, setEmail] = useState(() => {
    if (emailParam) return emailParam;
    try {
      return sessionStorage.getItem("subsense_reg_email") || "";
    } catch {
      return "";
    }
  });

  const [state, setState] = useState(
    token ? "loading" : isRegistered || regRef || emailParam ? "pending" : "prompt"
  );
  const [message, setMessage] = useState(
    token
      ? "Verifying your email..."
      : isRegistered || regRef || emailParam
      ? "Please check your inbox to activate your account."
      : "Enter your email to request a verification link."
  );
  const [verifiedEmail, setVerifiedEmail] = useState(emailParam || email);

  // Track whether verification email has been sent for this registration flow
  const [emailSent, setEmailSent] = useState(() => {
    try {
      const stored = sessionStorage.getItem("subsense_email_sent");
      if (stored === "true") return true;
      if (stored === "false") return false;
    } catch {}
    return false;
  });

  // Delivery status state: "not_sent" | "pending" | "delivered" | "bounced" | "dropped" | "deferred"
  const [deliveryStatus, setDeliveryStatus] = useState(() => (emailSent ? "pending" : "not_sent"));
  const [deliveryFailed, setDeliveryFailed] = useState(false);
  const [bounceReason, setBounceReason] = useState(null);

  // Resend and cooldown state (60s countdown)
  const [resending, setResending] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);
  const [resendNotice, setResendNotice] = useState(null);
  const [resendError, setResendError] = useState(null);

  // Change Email Modal state
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [newEmailInput, setNewEmailInput] = useState("");
  const [changeEmailLoading, setChangeEmailLoading] = useState(false);
  const [changeEmailError, setChangeEmailError] = useState(null);
  const [changeEmailSuccess, setChangeEmailSuccess] = useState(null);

  const hasRequestedTokenRef = useRef(false);
  const pollIntervalRef = useRef(null);
  const pollStartTimeRef = useRef(Date.now());

  // 60-second cooldown timer decrementer
  useEffect(() => {
    if (cooldownSeconds <= 0) return;
    const interval = setInterval(() => {
      setCooldownSeconds((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(interval);
  }, [cooldownSeconds]);

  // Escape key listener for accessible modal dismissal
  useEffect(() => {
    if (!isModalOpen) return;
    const handleKeyDown = (e) => {
      if (e.key === "Escape" && !changeEmailLoading) {
        setIsModalOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isModalOpen, changeEmailLoading]);

  // Clean up timer on unmount
  useEffect(() => {
    return () => {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }
    };
  }, []);

  // Update regRef if query param changes
  useEffect(() => {
    if (refFromUrl && refFromUrl !== regRef) {
      setRegRef(refFromUrl);
      try {
        sessionStorage.setItem("subsense_reg_ref", refFromUrl);
      } catch {
        // Ignore storage restrictions
      }
    }
  }, [refFromUrl, regRef]);

  // Transition handler when Browser A detects successful verification
  const handleVerificationSuccess = useCallback((confirmedEmail) => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }

    try {
      sessionStorage.removeItem("subsense_reg_ref");
      sessionStorage.removeItem("subsense_reg_email");
    } catch {
      // Ignore storage restrictions
    }

    const finalEmail = confirmedEmail || verifiedEmail || email || emailParam;
    setVerifiedEmail(finalEmail);
    setDeliveryFailed(false);
    setState("verified");
  }, [verifiedEmail, email, emailParam]);

  // 1. Direct Token Verification (Browser B where user clicks email link)
  useEffect(() => {
    if (!token) return;
    if (hasRequestedTokenRef.current) return;
    hasRequestedTokenRef.current = true;

    setState("loading");
    verifyEmail(token)
      .then((data) => {
        setState("success");
        const confirmedEmail = data.email || emailParam || email;
        setVerifiedEmail(confirmedEmail);

        // Broadcast to same-profile tabs via BroadcastChannel if available
        try {
          if (typeof BroadcastChannel !== "undefined") {
            const channel = new BroadcastChannel("subsense_auth_channel");
            channel.postMessage({
              type: "EMAIL_VERIFIED",
              email: confirmedEmail,
            });
            channel.close();
          }
        } catch {
          // Ignore BroadcastChannel errors in restricted contexts
        }
      })
      .catch((err) => {
        setState("error");
        setMessage(err.message || "This verification link is invalid or has expired.");
      });
  }, [token, emailParam, email]);

  // 2. Cross-Browser Return Detection via Polling & BroadcastChannel (Browser A waiting)
  useEffect(() => {
    // If this is Browser B (token present) or already verified, do not poll
    if (token || state === "verified" || state === "success") {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }
      return;
    }

    const activeRef = regRef || refFromUrl;
    const activeEmail = email || emailParam;

    // Must have at least a reference or email to poll
    if (!activeRef && !activeEmail) {
      return;
    }

    // A. Listen for BroadcastChannel events (instantaneous update for same-profile tabs)
    let channel = null;
    try {
      if (typeof BroadcastChannel !== "undefined") {
        channel = new BroadcastChannel("subsense_auth_channel");
        channel.onmessage = (event) => {
          if (event.data?.type === "EMAIL_VERIFIED") {
            handleVerificationSuccess(event.data.email);
          }
        };
      }
    } catch {
      // Ignore unsupported broadcast channel
    }

    // B. Periodic Backend Status Polling (cross-browser profiles, separate devices)
    pollStartTimeRef.current = Date.now();
    const MAX_POLL_DURATION_MS = 20 * 60 * 1000; // 20 minutes

    const checkStatus = async () => {
      // Stop polling after 20 minutes to save resources
      if (Date.now() - pollStartTimeRef.current > MAX_POLL_DURATION_MS) {
        if (pollIntervalRef.current) {
          clearInterval(pollIntervalRef.current);
          pollIntervalRef.current = null;
        }
        return;
      }

      try {
        const res = await checkRegistrationStatus(activeRef, activeEmail);
        if (res) {
          if (res.verified) {
            handleVerificationSuccess(res.email);
            return;
          }

          if (res.emailSent !== undefined) {
            const hasSent = Boolean(res.emailSent);
            setEmailSent(hasSent);
            try {
              sessionStorage.setItem("subsense_email_sent", hasSent ? "true" : "false");
            } catch {
              // Ignore storage restrictions
            }
          } else if (res.deliveryStatus && res.deliveryStatus !== "not_sent") {
            setEmailSent(true);
            try {
              sessionStorage.setItem("subsense_email_sent", "true");
            } catch {
              // Ignore storage restrictions
            }
          }

          if (typeof res.cooldownSeconds === "number" && res.cooldownSeconds > 0) {
            setCooldownSeconds((prev) => Math.max(prev, res.cooldownSeconds));
          }

          const currentDeliveryStatus = res.deliveryStatus || "pending";
          setDeliveryStatus(currentDeliveryStatus);

          // Check if webhook flagged this email as bounced or dropped
          if (
            res.deliveryFailed ||
            currentDeliveryStatus === "bounced" ||
            currentDeliveryStatus === "dropped"
          ) {
            setDeliveryFailed(true);
            const failureReason = currentDeliveryStatus === "dropped"
              ? "Email could not be delivered because this address is suppressed."
              : (res.bounceReason || "Email delivery failed. Please correct your email address.");
            setBounceReason(failureReason);
          } else if (currentDeliveryStatus === "delivered") {
            setDeliveryFailed(false);
            setBounceReason(null);
          }
        }
      } catch (err) {
        if (err.expired) {
          if (pollIntervalRef.current) {
            clearInterval(pollIntervalRef.current);
            pollIntervalRef.current = null;
          }
          setState("error");
          setMessage("Your registration session has expired. Please request a new verification email below.");
        }
        // Transient network or pending responses continue polling gracefully
      }
    };

    // Immediate initial probe
    checkStatus();

    // Poll every 2 seconds
    pollIntervalRef.current = setInterval(checkStatus, 2000);

    return () => {
      if (pollIntervalRef.current) {
        clearInterval(pollIntervalRef.current);
        pollIntervalRef.current = null;
      }
      if (channel) {
        channel.close();
      }
    };
  }, [token, regRef, refFromUrl, email, emailParam, state, handleVerificationSuccess]);

  async function handleResend(e) {
    if (e) e.preventDefault();
    const targetEmail = (email || emailParam).trim();
    if (!targetEmail || cooldownSeconds > 0 || resending) return;

    setResending(true);
    setResendNotice(null);
    setResendError(null);

    try {
      const res = await resendVerification(targetEmail);
      if (res?.regRef) {
        setRegRef(res.regRef);
        pollStartTimeRef.current = Date.now();
        try {
          sessionStorage.setItem("subsense_reg_ref", res.regRef);
          sessionStorage.setItem("subsense_reg_email", targetEmail);
        } catch {
          // Ignore storage restrictions
        }
      }
      setEmailSent(true);
      try {
        sessionStorage.setItem("subsense_email_sent", "true");
      } catch {
        // Ignore storage restrictions
      }
      setCooldownSeconds(60);
      setDeliveryFailed(false);
      setBounceReason(null);
      setDeliveryStatus("pending");
      setResendNotice(res.message || "Verification email request submitted. Delivery pending.");
    } catch (err) {
      if (err.code === "COOLDOWN") {
        const retryAfter = err.retryAfter || 60;
        setCooldownSeconds(retryAfter);
        setResendError(`Please wait ${retryAfter} seconds before requesting another email.`);
      } else if (err.code === "EMAIL_SUPPRESSED" || err.deliveryStatus === "dropped") {
        setDeliveryFailed(true);
        setDeliveryStatus("dropped");
        const msg = "Email could not be delivered because this address is suppressed.";
        setBounceReason(msg);
        setResendError(msg);
      } else {
        setResendError(
          err.message ||
            (emailSent
              ? "Failed to resend verification email. Please try again."
              : "Failed to send verification email. Please try again.")
        );
      }
    } finally {
      setResending(false);
    }
  }

  async function handleModalSubmit(e) {
    e.preventDefault();
    const targetNewEmail = newEmailInput.trim().toLowerCase();
    const currentEmail = (email || emailParam).trim().toLowerCase();

    if (!targetNewEmail || !/^\S+@\S+\.\S+$/.test(targetNewEmail)) {
      setChangeEmailError("Please enter a valid email address.");
      return;
    }

    if (targetNewEmail === currentEmail) {
      setChangeEmailError("The new email must be different from your current email address.");
      return;
    }

    setChangeEmailLoading(true);
    setChangeEmailError(null);
    setChangeEmailSuccess(null);

    try {
      const activeRef = regRef || refFromUrl;
      const res = await changeEmail({ newEmail: targetNewEmail, regRef: activeRef });

      // Update active state
      setEmail(targetNewEmail);
      setEmailSent(true);
      if (res?.regRef) {
        setRegRef(res.regRef);
        try {
          sessionStorage.setItem("subsense_reg_ref", res.regRef);
          sessionStorage.setItem("subsense_reg_email", targetNewEmail);
          sessionStorage.setItem("subsense_email_sent", "true");
        } catch {
          // Ignore storage restrictions
        }
      }

      setDeliveryFailed(false);
      setBounceReason(null);
      setCooldownSeconds(60);
      setChangeEmailSuccess(`Email updated! Verification email sent to ${targetNewEmail}.`);
      setResendNotice(`Verification email sent to ${targetNewEmail}.`);
      setResendError(null);

      // Close modal smoothly after 1.5 seconds
      setTimeout(() => {
        setIsModalOpen(false);
        setChangeEmailSuccess(null);
        setNewEmailInput("");
      }, 1500);
    } catch (err) {
      setChangeEmailError(err.message || "Failed to update email address.");
    } finally {
      setChangeEmailLoading(false);
    }
  }

  const handleNavigateToLogin = () => {
    if (pollIntervalRef.current) {
      clearInterval(pollIntervalRef.current);
      pollIntervalRef.current = null;
    }
    const finalEmail = verifiedEmail || emailParam || email;
    const next = new URLSearchParams();
    if (finalEmail) next.set("email", finalEmail);
    navigate(`/login?${next.toString()}`);
  };

  const activeEmailDisplay = emailParam || email || "your email";

  return (
    <>
      <Navbar />
      <main className="security-auth" style={{ paddingTop: "80px" }}>
        <section>
          {/* STATE 1: BROWSER A DETECTS VERIFICATION (SUCCESS SCREEN) */}
          {state === "verified" ? (
            <div className="verified-success-banner">
              <div className="verified-icon-circle" aria-hidden="true">✓</div>
              <h1 style={{ color: "#171329", fontSize: "26px", fontWeight: "800", marginBottom: "12px" }}>
                Email verified successfully!
              </h1>
              <p style={{ color: "#8B8498", fontSize: "14px", lineHeight: "1.6", marginBottom: "8px" }}>
                Your email address has been verified successfully. Sign in to open your dashboard.
              </p>
              {verifiedEmail && (
                <p style={{ color: "#7C3AED", fontSize: "13px", fontWeight: "600", marginBottom: "24px" }}>
                  {verifiedEmail}
                </p>
              )}
              <button
                type="button"
                onClick={handleNavigateToLogin}
                style={{ width: "100%", display: "block" }}
              >
                Sign In to Dashboard
              </button>
            </div>
          ) : state === "success" ? (
            /* STATE 2: BROWSER B VERIFIED VIA EMAIL LINK */
            <div className="verified-success-banner">
              <div className="verified-icon-circle" aria-hidden="true">✓</div>
              <h1 style={{ color: "#171329", fontSize: "26px", fontWeight: "800", marginBottom: "12px" }}>
                Email verified successfully!
              </h1>
              <p style={{ color: "#8B8498", fontSize: "14px", lineHeight: "1.6", marginBottom: "24px" }}>
                Sign in on this browser to open your dashboard.
              </p>
              {verifiedEmail && (
                <p style={{ color: "#7C3AED", fontSize: "13px", fontWeight: "600", marginBottom: "20px" }}>
                  Verified: {verifiedEmail}
                </p>
              )}
              <div>
                <button
                  type="button"
                  onClick={handleNavigateToLogin}
                  style={{
                    width: "100%",
                    display: "block",
                    background: "#FFFFFF",
                    border: "1px solid #E9DDFB",
                    color: "#171329",
                    boxShadow: "none",
                  }}
                >
                  Sign In on This Browser →
                </button>
              </div>
            </div>
          ) : (
            /* STATE 3: PENDING / WAITING / ERROR / PROMPT */
            <div>
              <h1>
                {state === "loading"
                  ? "Verifying email..."
                  : state === "error"
                  ? "Verification Link Notice"
                  : state === "pending"
                  ? (emailSent ? "Check your inbox" : "Verify your email")
                  : "Verify your email"}
              </h1>

              <p
                style={{
                  marginTop: "8px",
                  color:
                    state === "error"
                      ? "#DC2626"
                      : "#625B71",
                }}
              >
                {state === "pending"
                  ? (emailSent
                      ? `We've sent a verification link to ${activeEmailDisplay}.`
                      : `Click the button below to send a verification link to ${activeEmailDisplay}.`)
                  : message}
              </p>

              {/* Delivery Failure / Bounce / Suppressed Alert Banner */}
              {deliveryFailed && (
                <div className="delivery-failed-banner" role="alert">
                  <div className="delivery-failed-header">
                    <span>⚠️</span>
                    <span>
                      {deliveryStatus === "dropped"
                        ? "Email Delivery Suppressed"
                        : "Email Delivery Failed"}
                    </span>
                  </div>
                  <div className="delivery-failed-body">
                    {deliveryStatus === "dropped"
                      ? "Email could not be delivered because this address is suppressed."
                      : "Email delivery failed. Please correct your email address."}
                    {bounceReason && bounceReason !== (deliveryStatus === "dropped" ? "Email could not be delivered because this address is suppressed." : "Email delivery failed. Please correct your email address.") && (
                      <div className="delivery-bounce-detail">
                        Details: {bounceReason}
                      </div>
                    )}
                  </div>
                  <div className="delivery-failed-actions">
                    <button
                      type="button"
                      className="btn-change-email"
                      onClick={() => {
                        setChangeEmailError(null);
                        setChangeEmailSuccess(null);
                        setNewEmailInput("");
                        setIsModalOpen(true);
                      }}
                    >
                      ✏️ Change Email Address
                    </button>
                    <button
                      type="button"
                      className="btn-resend-retry"
                      onClick={handleResend}
                      disabled={cooldownSeconds > 0 || resending}
                    >
                      {resending
                        ? (emailSent ? "Sending..." : "Sending verification email...")
                        : cooldownSeconds > 0
                        ? `Retry in ${cooldownSeconds}s`
                        : emailSent
                        ? "Retry Sending"
                        : "Send Verification Email"}
                    </button>
                  </div>
                </div>
              )}

              {state === "pending" && !deliveryFailed && (
                <div style={{ marginTop: "16px" }}>
                  {!emailSent ? (
                    <div
                      className="verification-live-indicator"
                      style={{
                        borderColor: "#DDD6FE",
                        background: "#F5F3FF",
                        color: "#7C3AED",
                      }}
                    >
                      <span style={{ fontSize: "16px" }}>✉️</span>
                      <span>
                        Verification email ready to be sent to <strong>{activeEmailDisplay}</strong>. Click below to receive your activation link.
                      </span>
                    </div>
                  ) : deliveryStatus === "delivered" ? (
                    <div
                      className="verification-live-indicator"
                      style={{
                        borderColor: "#BBF7D0",
                        background: "#ECFDF5",
                        color: "#16A34A",
                      }}
                    >
                      <span style={{ fontSize: "16px", fontWeight: "bold" }}>✓</span>
                      <span>
                        Verification email delivered. Please check your inbox (or spam folder) and click the link to activate your account.
                      </span>
                    </div>
                  ) : deliveryStatus === "deferred" ? (
                    <div
                      className="verification-live-indicator"
                      style={{
                        borderColor: "#FDE68A",
                        background: "#FFFBEB",
                        color: "#D97706",
                      }}
                    >
                      <span>⏳</span>
                      <span>
                        Verification email delivery is deferred by recipient server. Retrying automatically...
                      </span>
                    </div>
                  ) : (
                    <div className="verification-live-indicator">
                      <span className="live-pulse-dot" aria-hidden="true"></span>
                      <span>
                        Verification email request submitted. Delivery pending... Click the link in your email on <strong>any device or browser profile</strong>. This page will automatically update.
                      </span>
                    </div>
                  )}

                  <p className="cross-browser-hint">
                    {emailSent
                      ? "Click the confirmation link inside your email to complete registration. Don't see it? Check your spam folder or request a new link below."
                      : "Once sent, click the confirmation link inside your email on any device or browser profile to activate your account."}
                  </p>
                </div>
              )}

              {resendNotice && (
                <div
                  style={{
                    margin: "14px 0",
                    padding: "10px 14px",
                    borderRadius: "8px",
                    background: "#ECFDF5",
                    border: "1px solid #BBF7D0",
                    color: "#16A34A",
                    fontSize: "13px",
                  }}
                >
                  ✓ {resendNotice}
                </div>
              )}

              {resendError && (
                <div
                  style={{
                    margin: "14px 0",
                    padding: "10px 14px",
                    borderRadius: "8px",
                    background: "#FEF2F2",
                    border: "1px solid #FECACA",
                    color: "#DC2626",
                    fontSize: "13px",
                  }}
                >
                  ✕ {resendError}
                </div>
              )}

              <div style={{ marginTop: "20px" }}>
                {state === "error" && (
                  <div style={{ marginBottom: "20px" }}>
                    <Link
                      to="/login"
                      style={{
                        width: "100%",
                        textAlign: "center",
                        display: "block",
                        marginBottom: "16px",
                        background: "linear-gradient(135deg, #8B5CF6 0%, #7C3AED 100%)",
                        color: "#fff",
                        padding: "12px 20px",
                        borderRadius: "8px",
                        fontWeight: 600,
                        textDecoration: "none",
                      }}
                    >
                      Sign In to SubSense AI →
                    </Link>
                    <p style={{ fontSize: "12.5px", color: "#8B8498", textAlign: "center", margin: "0 0 16px" }}>
                      If you already verified or need a new link, request a fresh email below:
                    </p>
                  </div>
                )}

                <form onSubmit={handleResend}>
                  <label
                    htmlFor="verify-email-input"
                    style={{
                      fontSize: "13px",
                      color: "#625B71",
                      fontWeight: 600,
                      display: "block",
                      marginBottom: "-8px",
                    }}
                  >
                    {emailSent ? "Need a new verification link?" : "Registered email address"}
                  </label>
                  <input
                    id="verify-email-input"
                    type="email"
                    required
                    placeholder="Enter your email address"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    disabled={resending || cooldownSeconds > 0}
                  />

                  <div style={{ display: "grid", gap: "10px" }}>
                    <button
                      type="submit"
                      disabled={resending || cooldownSeconds > 0}
                      style={{
                        background: cooldownSeconds > 0 ? "#F8FAFC" : undefined,
                        border: cooldownSeconds > 0 ? "1px solid #E9DDFB" : undefined,
                        color: cooldownSeconds > 0 ? "#8B8498" : undefined,
                        boxShadow: cooldownSeconds > 0 ? "none" : undefined,
                        cursor: cooldownSeconds > 0 ? "not-allowed" : "pointer",
                      }}
                    >
                      {resending
                        ? (emailSent ? "Sending fresh link..." : "Sending verification email...")
                        : cooldownSeconds > 0
                        ? `Resend available in ${cooldownSeconds}s`
                        : emailSent
                        ? "Resend Verification Email"
                        : "Send Verification Email"}
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setChangeEmailError(null);
                        setChangeEmailSuccess(null);
                        setNewEmailInput("");
                        setIsModalOpen(true);
                      }}
                      style={{
                        background: "#F3E8FF",
                        border: "1px solid #E9DDFB",
                        color: "#7C3AED",
                        boxShadow: "none",
                      }}
                    >
                      Wrong email? Change Email Address
                    </button>
                  </div>

                  <div style={{ textAlign: "center", marginTop: "12px" }}>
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
              </div>
            </div>
          )}
        </section>
      </main>

      {/* Change Email Modal */}
      {isModalOpen && (
        <div
          className="email-modal-backdrop"
          onClick={() => !changeEmailLoading && setIsModalOpen(false)}
          role="presentation"
        >
          <div
            className="email-modal-card"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="change-email-title"
          >
            {/* Modal Header */}
            <div className="email-modal-header">
              <div className="email-modal-header-left">
                <div className="email-modal-header-icon" aria-hidden="true">
                  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect width="20" height="16" x="2" y="4" rx="2" />
                    <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                  </svg>
                </div>
                <h2 id="change-email-title" className="email-modal-title">Change Email Address</h2>
              </div>
              <button
                type="button"
                className="email-modal-close"
                onClick={() => !changeEmailLoading && setIsModalOpen(false)}
                aria-label="Close modal"
                disabled={changeEmailLoading}
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M18 6 6 18" />
                  <path d="m6 6 12 12" />
                </svg>
              </button>
            </div>

            <p className="email-modal-subtitle">
              Enter your corrected email address. We'll invalidate the old link and immediately dispatch a new verification email.
            </p>

            {/* Current Address Badge */}
            {email && (
              <div className="email-modal-current">
                <span className="email-modal-current-label">Current address:</span>
                <span className="email-modal-current-val">{email}</span>
              </div>
            )}

            {/* Error and Success Alerts */}
            {changeEmailError && (
              <div className="email-modal-error" role="alert">
                <svg className="email-modal-alert-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <circle cx="12" cy="12" r="10" />
                  <line x1="12" y1="8" x2="12" y2="12" />
                  <line x1="12" y1="16" x2="12.01" y2="16" />
                </svg>
                <span>{changeEmailError}</span>
              </div>
            )}

            {changeEmailSuccess && (
              <div className="email-modal-success" role="status">
                <svg className="email-modal-alert-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M20 6 9 17l-5-5" />
                </svg>
                <span>{changeEmailSuccess}</span>
              </div>
            )}

            {/* Form */}
            <form onSubmit={handleModalSubmit} className="email-modal-form" noValidate>
              <div className="email-modal-field">
                <label htmlFor="newEmailInput" className="email-modal-label">
                  New Email Address
                </label>
                <div className="email-modal-input-wrapper">
                  <svg className="email-modal-input-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <rect width="20" height="16" x="2" y="4" rx="2" />
                    <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
                  </svg>
                  <input
                    id="newEmailInput"
                    className="email-modal-input"
                    type="email"
                    required
                    placeholder="name@example.com"
                    value={newEmailInput}
                    onChange={(e) => {
                      setNewEmailInput(e.target.value);
                      setChangeEmailError(null);
                    }}
                    disabled={changeEmailLoading || Boolean(changeEmailSuccess)}
                    autoFocus
                    autoComplete="email"
                  />
                </div>
              </div>

              {/* Action Buttons Footer */}
              <div className="email-modal-actions">
                <button
                  type="button"
                  className="email-modal-btn-cancel"
                  onClick={() => setIsModalOpen(false)}
                  disabled={changeEmailLoading}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="email-modal-btn-submit"
                  disabled={changeEmailLoading || Boolean(changeEmailSuccess)}
                >
                  {changeEmailLoading ? (
                    <>
                      <span className="email-modal-spinner" aria-hidden="true" />
                      <span>Updating...</span>
                    </>
                  ) : (
                    <span>Update & Send Verification</span>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
