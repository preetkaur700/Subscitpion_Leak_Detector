import { Link, useNavigate, useSearchParams } from "react-router-dom";
import "../styles/Login.css";
import Navbar from "../components/Navbar";
import { useState, useEffect } from "react";
import {
  FaGoogle,
  FaEye,
  FaEyeSlash,
  FaEnvelope,
  FaLock,
  FaShieldAlt,
  FaFileInvoice,
  FaSearchDollar,
  FaBell,
} from "react-icons/fa";
import { loginUser, verifyTwoFactorLogin, resendTwoFactorCode } from "../services/authApi";
import { useAuth } from "../hooks/useAuth";
import { isTokenExpired, logoutUser } from "../services/apiClient";
import API_URL from "../config/api";

export default function Login() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { login } = useAuth();

  const [showPassword, setShowPassword] = useState(false);
  const [rememberMe, setRememberMe] = useState(true);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState("");
  const [infoMessage, setInfoMessage] = useState("");
  const [isGoogleAccountError, setIsGoogleAccountError] = useState(false);
  const [unverifiedEmail, setUnverifiedEmail] = useState("");
  const [notFoundEmail, setNotFoundEmail] = useState("");
  const [activeSession, setActiveSession] = useState(false);
  const [activeSessionEmail, setActiveSessionEmail] = useState("");
  const [loginChallenge, setLoginChallenge] = useState("");
  const [twoFactorCode, setTwoFactorCode] = useState("");
  const [twoFactorBusy, setTwoFactorBusy] = useState(false);
  const [otpEmailHint, setOtpEmailHint] = useState("");
  const [otpResendWait, setOtpResendWait] = useState(0);

  const continueAfterAuthentication = () => navigate("/dashboard", { replace: true });

  const [form, setForm] = useState(() => ({
    email: searchParams.get("email") || localStorage.getItem("email") || "",
    password: "",
  }));

  useEffect(() => {
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const challenge = fragment.get("twoFactorChallenge");
    if (!challenge) return;
    setLoginChallenge(challenge);
    setOtpEmailHint(fragment.get("emailHint") || searchParams.get("email") || "your registered email");
    setOtpResendWait(60);
    if (fragment.get("deliveryFailed") === "1") setErrorMessage("We couldn't deliver the code. Use resend to try again.");
    setActiveSession(false);
    setActiveSessionEmail("");
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}`);
  }, []);

  useEffect(() => {
    if (otpResendWait <= 0) return undefined;
    const timer = window.setInterval(() => setOtpResendWait((value) => Math.max(0, value - 1)), 1000);
    return () => window.clearInterval(timer);
  }, [otpResendWait > 0]);

  // Handle URL query parameters and existing authenticated session
  useEffect(() => {
    const errorParam = searchParams.get("error");
    const registeredParam = searchParams.get("registered");
    const verifiedParam = searchParams.get("verified");
    const resetParam = searchParams.get("reset");
    const emailParam = searchParams.get("email");
    const switchParam = searchParams.get("switch");

    // If explicit switch requested, immediately clear local and backend session
    if (switchParam === "true") {
      logoutUser({ skipRedirect: true }).then(() => {
        setActiveSession(false);
        setActiveSessionEmail("");
      });
      return;
    }

    // Check if user already has an active, valid session without switch intent or notices
    const existingToken = localStorage.getItem("token");
    if (
      existingToken &&
      !isTokenExpired(existingToken, 0) &&
      !errorParam &&
      !registeredParam &&
      !verifiedParam &&
      !resetParam
    ) {
      setActiveSession(true);
      setActiveSessionEmail(localStorage.getItem("email") || "");
    } else {
      setActiveSession(false);
      setActiveSessionEmail("");
    }

    if (emailParam) {
      setForm((prev) => ({ ...prev, email: emailParam }));
    } else {
      const savedEmail = localStorage.getItem("email");
      if (savedEmail) {
        setForm((prev) => (prev.email ? prev : { ...prev, email: savedEmail }));
      }
    }

    if (errorParam === "google_auth_failed" || errorParam === "access_denied") {
      setErrorMessage(
        "Google sign-in was cancelled or access was denied. Please try again."
      );
    } else if (errorParam === "account_exists_with_password") {
      setErrorMessage(
        "An account with this email already exists using password authentication. Please enter your password to log in."
      );
    } else if (errorParam === "already_registered") {
      setErrorMessage(
        emailParam
          ? `An account for ${emailParam} is already registered. Please sign in below.`
          : "This account is already registered. Please sign in below."
      );
    } else if (
      errorParam === "missing_state" ||
      errorParam === "invalid_state" ||
      errorParam === "invalid_state_purpose"
    ) {
      setErrorMessage("Authentication session expired. Please try signing in again.");
    }

    if (registeredParam === "true") {
      setInfoMessage(
        "Registration successful! Please check your email to verify your account."
      );
    } else if (verifiedParam === "true") {
      setInfoMessage(
        "Your email has been verified successfully. Please log in to continue."
      );
    } else if (resetParam === "true") {
      setInfoMessage(
        "Password reset successfully. You can now log in with your new password."
      );
    }
  }, [searchParams]);

  const handleChange = (e) => {
    setErrorMessage("");
    setInfoMessage("");
    setIsGoogleAccountError(false);
    setNotFoundEmail("");
    const { name, value } = e.target;
    setForm((prev) => ({
      ...prev,
      [name]: value,
    }));
  };

  const handleLogin = async (e) => {
    e.preventDefault();
    setErrorMessage("");
    setInfoMessage("");
    setIsGoogleAccountError(false);
    setUnverifiedEmail("");
    setNotFoundEmail("");

    const trimmedEmail = form.email.trim();
    if (!trimmedEmail) {
      setErrorMessage("Please enter your email address.");
      return;
    }

    if (!/^\S+@\S+\.\S+$/.test(trimmedEmail)) {
      setErrorMessage("Please enter a valid email address.");
      return;
    }

    if (!form.password) {
      setErrorMessage("Please enter your password.");
      return;
    }

    try {
      setLoading(true);
      const res = await loginUser({
        email: trimmedEmail,
        password: form.password,
        rememberMe,
      });

      if (res.requires_two_factor && res.challenge) {
        setLoginChallenge(res.challenge);
        setTwoFactorCode("");
        setOtpEmailHint(res.email_hint || res.user?.email || trimmedEmail);
        setOtpResendWait(res.resend_after_seconds || 60);
        setForm((prev) => ({ ...prev, password: "" }));
        setErrorMessage(res.delivery_failed ? (res.message || "We couldn't deliver the code. Use resend to try again.") : "");
        setInfoMessage(res.delivery_failed ? "" : `We sent a six-digit code to ${res.email_hint || res.user?.email || trimmedEmail}.`);
        return;
      }

      if (res.token) {
        const userEmail = res.user?.email || trimmedEmail;
        localStorage.setItem("token", res.token);
        localStorage.setItem("email", userEmail);
        localStorage.removeItem("subsense-selected-account");
        if (login) {
          login(res.token, userEmail);
        }
        window.dispatchEvent(
          new CustomEvent("subsense-token-refreshed", { detail: res.token })
        );

        await continueAfterAuthentication();
      } else {
        throw new Error("Login failed. No token received.");
      }
    } catch (err) {
      const message = err.message || "Invalid email or password.";

      if (
        err.code === "USER_NOT_FOUND" ||
        message.includes("No account found")
      ) {
        setNotFoundEmail(trimmedEmail);
        setErrorMessage(
          "No account found with this email. Please create an account to get started."
        );
      } else if (
        err.code === "GOOGLE_ACCOUNT" ||
        message.includes("Google Sign-In") ||
        message.includes("continue with Google")
      ) {
        setIsGoogleAccountError(true);
        setErrorMessage(
          "This account uses Google Sign-In and does not have an application password. Please click 'Continue with Google' below."
        );
      } else if (
        err.code === "EMAIL_UNVERIFIED" ||
        message.includes("verify your email")
      ) {
        setUnverifiedEmail(trimmedEmail);
        setErrorMessage("Please verify your email before signing in.");
      } else {
        setErrorMessage(message);
      }
    } finally {
      setLoading(false);
    }
  };

  const handleTwoFactorLogin = async (event) => {
    event.preventDefault();
    if (!loginChallenge || !twoFactorCode.trim()) return;
    setErrorMessage(""); setInfoMessage(""); setTwoFactorBusy(true);
    try {
      const result = await verifyTwoFactorLogin(loginChallenge, twoFactorCode.trim());
      if (!result.token) throw new Error("Sign-in could not be completed. Please try again.");
      const userEmail = result.user?.email || form.email || localStorage.getItem("email") || "";
      localStorage.setItem("token", result.token);
      if (userEmail) localStorage.setItem("email", userEmail);
      localStorage.removeItem("subsense-selected-account");
      login?.(result.token, userEmail);
      window.dispatchEvent(new CustomEvent("subsense-token-refreshed", { detail: result.token }));
      await continueAfterAuthentication();
    } catch (err) { setErrorMessage(err.message || "The email code could not be verified."); }
    finally { setTwoFactorBusy(false); }
  };

  const handleResendTwoFactor = async () => {
    if (!loginChallenge || otpResendWait > 0 || twoFactorBusy) return;
    setTwoFactorBusy(true); setErrorMessage(""); setInfoMessage("");
    try {
      const result = await resendTwoFactorCode(loginChallenge);
      setOtpResendWait(result.resend_after_seconds || 60);
      if (result.delivery_failed) setErrorMessage(result.message || "We couldn't deliver a new code. Please try again later.");
      else setInfoMessage(`A new code was sent to ${result.email_hint || otpEmailHint}.`);
    } catch (err) { setErrorMessage(err.message || "Unable to resend the code."); }
    finally { setTwoFactorBusy(false); }
  };

  const cancelTwoFactorLogin = () => {
    setLoginChallenge(""); setTwoFactorCode(""); setErrorMessage(""); setInfoMessage(""); setOtpResendWait(0);
  };

  const handleGoogleLogin = () => {
    setGoogleLoading(true);
    window.location.href = `${API_URL}/auth/google?intent=login`;
  };

  const handleContinueToDashboard = () => {
    continueAfterAuthentication();
  };

  const handleSwitchAccount = async () => {
    await logoutUser({ skipRedirect: true });
    setActiveSession(false);
    setActiveSessionEmail("");
    setForm({ email: "", password: "" });
    setErrorMessage("");
    setInfoMessage("");
    setNotFoundEmail("");
  };

  return (
    <div className="auth-screen">
      {/* Top Navbar */}
      <Navbar page="login" />

      {/* Minimal Light-Blue & White Decorative Background */}
      <div className="auth-bg" aria-hidden="true">
        <span className="login-corner-shape login-corner-shape-1" />
        <span className="login-corner-shape login-corner-shape-2" />

        <div className="login-waves">
          <svg viewBox="0 0 1440 180" preserveAspectRatio="none">
            <path
              d="M0,74 C320,140 640,26 980,86 C1190,122 1340,94 1440,66 L1440,180 L0,180 Z"
              fill="#eff6ff"
              fillOpacity="0.85"
            />
            <path
              d="M0,112 C300,68 680,152 1040,98 C1240,68 1360,94 1440,112 L1440,180 L0,180 Z"
              fill="#ffffff"
              fillOpacity="0.7"
            />
          </svg>
        </div>
      </div>

      {/* Main Container */}
      <section className="auth-wrapper">
        {/* Left Side: Value Proposition & Stats */}
        <div className="hero-box">
          <span className="top-badge">AI Subscription Intelligence</span>

          <h1>
            Track every subscription.
            <br />
            <span className="login-hero-highlight">Save more every month.</span>
          </h1>

          <p>
            Connect Gmail securely and let AI discover hidden subscriptions,
            recurring payments, forgotten trials, and renewal dates.
          </p>

          <div className="feature-list">
            <div className="feature-item">
              <FaShieldAlt className="feature-badge-icon" aria-hidden="true" />
              <span>Bank-Grade OAuth Security</span>
            </div>
            <div className="feature-item">
              <FaFileInvoice className="feature-badge-icon" aria-hidden="true" />
              <span>Read-Only Receipt Scanning</span>
            </div>
            <div className="feature-item">
              <FaSearchDollar className="feature-badge-icon" aria-hidden="true" />
              <span>Automated AI Leak Detection</span>
            </div>
            <div className="feature-item">
              <FaBell className="feature-badge-icon" aria-hidden="true" />
              <span>Smart Renewal Notifications</span>
            </div>
          </div>

          {/* Stats Bar */}
          <div className="stats-row">
            <div className="stats-box">
              <h2>10K+</h2>
              <span>Subscriptions Managed</span>
            </div>

            <div className="stats-box">
              <h2>₹1.8Cr+</h2>
              <span>Unused Leaks Detected</span>
            </div>

            <div className="stats-box">
              <h2>99.9%</h2>
              <span>Scan Accuracy</span>
            </div>
          </div>

          {/* Trusted Badges */}
          <div className="partner-section">
            <p>Monitors recurring charges from services like</p>
            <div className="partner-list">
              <div className="partner-item">Netflix</div>
              <div className="partner-item">Spotify</div>
              <div className="partner-item">Amazon Prime</div>
              <div className="partner-item">Adobe CC</div>
              <div className="partner-item">Hotstar</div>
            </div>
          </div>
        </div>

        {/* Right Side: Sign-In Panel */}
        <div className="signin-panel">
          {loginChallenge ? (
            <div className="two-factor-login">
              <div className="two-factor-login-icon"><FaShieldAlt aria-hidden="true" /></div>
              <h2 className="login-title">Verify It&apos;s You</h2>
              <p className="login-subtitle">We sent a six-digit verification code to {otpEmailHint || "your registered email"}.</p>
              {errorMessage && <div className="auth-alert error" role="alert">{errorMessage}</div>}
              {infoMessage && <div className="auth-alert success" role="status">{infoMessage}</div>}
              <form onSubmit={handleTwoFactorLogin}>
                <label htmlFor="two-factor-login-code">Six-digit verification code</label>
                <div className="input-box"><FaShieldAlt className="input-icon" aria-hidden="true" /><input id="two-factor-login-code" autoFocus value={twoFactorCode} onChange={(event) => setTwoFactorCode(event.target.value.replace(/\D/g, "").slice(0, 6))} inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="000000" required /></div>
                <button type="submit" className="login-btn" disabled={twoFactorBusy || twoFactorCode.length !== 6}>{twoFactorBusy ? "Verifying…" : "Verify & Continue"}</button>
              </form>
              <button type="button" className="two-factor-login-link" disabled={twoFactorBusy || otpResendWait > 0} onClick={handleResendTwoFactor}>
                {otpResendWait > 0 ? `Resend code in ${otpResendWait}s` : "Resend OTP"}
              </button>
              <p className="two-factor-recovery-help">Can&apos;t access this inbox? <a href="mailto:support@subsense.ai?subject=SubSense%20AI%20account%20recovery">Request account recovery from support</a>. Support will verify your identity before changing your security settings.</p>
              <button type="button" className="two-factor-login-link" disabled={twoFactorBusy} onClick={cancelTwoFactorLogin}>Back to sign in</button>
            </div>
          ) : activeSession ? (
            <div className="active-session-box" style={{ textAlign: "center", padding: "10px 0" }}>
              <div className="active-session-pill">
                ACTIVE SESSION
              </div>
              <h2 className="login-title" style={{ fontSize: "24px", marginBottom: "8px" }}>
                Already Signed In
              </h2>
              <p className="login-subtitle" style={{ marginBottom: "26px" }}>
                You are currently signed in as<br />
                <strong className="active-session-email">
                  {activeSessionEmail || "Current User"}
                </strong>
              </p>

              <button
                type="button"
                className="login-btn"
                onClick={handleContinueToDashboard}
                style={{ width: "100%", marginBottom: "14px", height: "46px", fontSize: "15px", fontWeight: "600" }}
              >
                Continue to Dashboard →
              </button>

              <button
                type="button"
                className="google-btn"
                onClick={handleSwitchAccount}
              >
                Switch Account / Sign In with Another User
              </button>

              <p className="active-session-note">
                Want to use another account? Click switch to sign out and enter new credentials.
              </p>
            </div>
          ) : (
            <>
              <h2 className="login-title">Welcome back</h2>
              <p className="login-subtitle">
                Log in to manage your subscriptions.
              </p>

              {/* Info or Success Notice */}
              {infoMessage && (
                <div className="auth-alert success" role="status">
                  <span>{infoMessage}</span>
                </div>
              )}

              {/* Error Notice */}
              {errorMessage && (
                <div className="auth-alert error" role="alert">
                  <span>{errorMessage}</span>
                  {notFoundEmail && (
                    <div style={{ marginTop: "6px" }}>
                      <Link
                        to={`/register?email=${encodeURIComponent(notFoundEmail)}`}
                        className="auth-alert-inline-link"
                      >
                        Create account for {notFoundEmail} →
                      </Link>
                    </div>
                  )}
                  {unverifiedEmail && (
                    <Link
                      to={`/verify-email?email=${encodeURIComponent(
                        unverifiedEmail
                      )}`}
                      style={{ marginTop: "4px" }}
                    >
                      Click here to verify your email →
                    </Link>
                  )}
                </div>
              )}

              <form onSubmit={handleLogin} noValidate>
                <label htmlFor="login-email">Email Address</label>
                <div className="input-box">
                  <FaEnvelope className="input-icon" aria-hidden="true" />
                  <input
                    id="login-email"
                    type="email"
                    name="email"
                    value={form.email}
                    onChange={handleChange}
                    placeholder="Enter your email"
                    autoComplete="email"
                    disabled={loading || googleLoading}
                  />
                </div>

                <label htmlFor="login-password">Password</label>
                <div className="input-box">
                  <FaLock className="input-icon" aria-hidden="true" />
                  <input
                    id="login-password"
                    type={showPassword ? "text" : "password"}
                    name="password"
                    value={form.password}
                    onChange={handleChange}
                    placeholder="Enter your password"
                    autoComplete="current-password"
                    disabled={loading || googleLoading}
                  />
                  <button
                    type="button"
                    className="eye-icon"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    tabIndex={0}
                    style={{ background: "none", border: "none", padding: 0 }}
                  >
                    {showPassword ? <FaEyeSlash /> : <FaEye />}
                  </button>
                </div>

                <div className="remember-row">
                  <label htmlFor="remember-me">
                    <input
                      id="remember-me"
                      type="checkbox"
                      checked={rememberMe}
                      onChange={(e) => setRememberMe(e.target.checked)}
                      disabled={loading || googleLoading}
                    />
                    Remember me
                  </label>

                  <Link to="/forgot-password">Forgot Password?</Link>
                </div>

                <button
                  type="submit"
                  className="login-btn"
                  disabled={loading || googleLoading}
                >
                  {loading ? "Logging in..." : "Login"}
                </button>
              </form>

              <div className="divider" aria-hidden="true">
                <span>OR</span>
              </div>

              {/* Continue with Google */}
              <button
                type="button"
                className="google-btn"
                onClick={handleGoogleLogin}
                disabled={loading || googleLoading}
                style={
                  isGoogleAccountError
                    ? {
                        border: "2px solid #7C3AED",
                        boxShadow: "0 0 16px rgba(124, 58, 237, 0.25)",
                      }
                    : {}
                }
              >
                <FaGoogle className="google-icon" aria-hidden="true" />
                <span>
                  {googleLoading
                    ? "Connecting to Google..."
                    : "Continue with Google"}
                </span>
              </button>

              <p className="signup-link">
                Don't have an account? <Link to="/register">Create Account</Link>
              </p>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
