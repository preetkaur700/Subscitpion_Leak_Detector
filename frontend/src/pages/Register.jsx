import { Link, useNavigate, useSearchParams } from "react-router-dom";
import "../styles/register.css";
import Navbar from "../components/Navbar";
import { registerUser } from "../services/authApi";
import { useState, useEffect } from "react";
import API_URL from "../config/api";
import {
  FaGoogle,
  FaEye,
  FaEyeSlash,
  FaLock,
  FaUser,
  FaEnvelope,
  FaShieldAlt,
  FaBolt,
  FaBell,
  FaCoins,
  FaFileContract,
  FaLinkedinIn,
  FaTwitter,
  FaFacebookF,
} from "react-icons/fa";

export default function Register() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [googleLoading, setGoogleLoading] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const errorParam = searchParams.get("error");
    const emailParam = searchParams.get("email");

    if (emailParam) {
      setForm((prev) => ({ ...prev, email: emailParam }));
    }

    if (errorParam === "already_registered") {
      setError(
        emailParam
          ? `An account for ${emailParam} is already registered. Please log in.`
          : "This account is already registered. Please log in."
      );
    } else if (errorParam === "google_auth_failed" || errorParam === "access_denied") {
      setError("Google registration was cancelled or access was denied. Please try again.");
    }
  }, [searchParams]);

  const [form, setForm] = useState(() => ({
    name: "",
    email: searchParams.get("email") || "",
    password: "",
    confirmPassword: "",
    acceptedTerms: false,
  }));

  const passwordRules = [
    ["At least 8 characters", form.password.length >= 8],
    ["Uppercase letter", /[A-Z]/.test(form.password)],
    ["Lowercase letter", /[a-z]/.test(form.password)],
    ["Number", /\d/.test(form.password)],
    ["Special character", /[^A-Za-z0-9]/.test(form.password)],
  ];
  const passedRules = passwordRules.filter(([, passed]) => passed).length;
  const passwordStrength = !form.password
    ? ""
    : passedRules <= 2
    ? "Weak"
    : passedRules < 5
    ? "Medium"
    : "Strong";

  const handleChange = (e) => {
    setError("");
    const { name, value, type, checked } = e.target;
    setForm((prev) => ({
      ...prev,
      [name]: type === "checkbox" ? checked : value,
    }));
  };

  const handleRegister = async (e) => {
    e.preventDefault();
    setError("");

    const trimmedName = form.name.trim();
    const trimmedEmail = form.email.trim();

    if (!trimmedName) {
      setError("Please enter your full name.");
      return;
    }

    if (!trimmedEmail || !/^\S+@\S+\.\S+$/.test(trimmedEmail)) {
      setError("Please enter a valid email address.");
      return;
    }

    if (!form.password) {
      setError("Please create a password.");
      return;
    }

    if (passedRules !== passwordRules.length) {
      setError(
        "Password must contain at least 8 characters, an uppercase letter, lowercase letter, number, and special character."
      );
      return;
    }

    if (form.password !== form.confirmPassword) {
      setError("Passwords do not match.");
      return;
    }

    if (!form.acceptedTerms) {
      setError("Please accept the Terms of Service and Privacy Policy.");
      return;
    }

    try {
      setLoading(true);
      const res = await registerUser({
        name: trimmedName,
        email: trimmedEmail,
        password: form.password,
      });

      // Some registration providers may issue a session immediately. When they
      // do, continue to the protected dashboard; email/password registration
      // still requires the existing email verification step first.
      if (res?.token) {
        localStorage.setItem("token", res.token);
        localStorage.setItem("email", res.user?.email || trimmedEmail);
        window.dispatchEvent(new CustomEvent("subsense-token-refreshed", { detail: res.token }));
        navigate("/dashboard", { replace: true });
        return;
      }

      if (res?.regRef) {
        try {
          sessionStorage.setItem("subsense_reg_ref", res.regRef);
          sessionStorage.setItem("subsense_reg_email", trimmedEmail);
          sessionStorage.setItem("subsense_email_sent", res.emailSent !== false ? "true" : "false");
        } catch {
          // Ignore storage restrictions
        }
      }

      // Navigate to email verification page with pre-filled email and registration reference
      const refQuery = res?.regRef ? `&ref=${encodeURIComponent(res.regRef)}` : "";
      navigate(
        `/verify-email?email=${encodeURIComponent(trimmedEmail)}&registered=true${refQuery}`
      );
    } catch (err) {
      setError(err.message || "Registration failed. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignup = () => {
    setGoogleLoading(true);
    window.location.href = `${API_URL}/auth/google?intent=register`;
  };

  return (
    <div className="register-page register-theme-light">
      {/* Top Navbar */}
      <Navbar page="register" />

      {/* Subtle Lavender Background Wash */}
      <div className="signup-background" aria-hidden="true">
        <span className="reg-bg-orb reg-bg-orb-1" />
        <span className="reg-bg-orb reg-bg-orb-2" />
      </div>

      <div className="register-container">
        {/* Left Column: Registration Card */}
        <div className="signup-card">
          <h1>
            Create <span className="signup-heading-highlight">Your Account</span>
          </h1>
          <p className="signup-subtitle">
            Start managing your subscriptions smarter.
          </p>

          {error && (
            <div className="auth-alert error" role="alert">
              <span>{error}</span>
              {error.toLowerCase().includes("already registered") && (
                <div style={{ marginTop: "6px" }}>
                  <Link
                    to={`/login${searchParams.get("email") ? `?email=${encodeURIComponent(searchParams.get("email"))}` : ""}`}
                    className="signup-switch-link"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "4px",
                      color: "#7c3aed",
                      fontWeight: 600,
                      textDecoration: "underline",
                      fontSize: "13px",
                      marginTop: 0,
                    }}
                  >
                    Go to Login &rarr;
                  </Link>
                </div>
              )}
            </div>
          )}

          <form onSubmit={handleRegister} noValidate>
            <label htmlFor="reg-name">Full Name</label>
            <div className="register-input-box">
              <FaUser className="register-input-icon" aria-hidden="true" />
              <input
                id="reg-name"
                type="text"
                name="name"
                value={form.name}
                onChange={handleChange}
                placeholder="Enter your name"
                autoComplete="name"
                disabled={loading || googleLoading}
              />
            </div>

            <label htmlFor="reg-email">Email Address</label>
            <div className="register-input-box">
              <FaEnvelope className="register-input-icon" aria-hidden="true" />
              <input
                id="reg-email"
                type="email"
                name="email"
                value={form.email}
                onChange={handleChange}
                placeholder="example@email.com"
                autoComplete="email"
                disabled={loading || googleLoading}
              />
            </div>

            <label htmlFor="reg-password">Password</label>
            <div className="register-password-box">
              <FaLock className="register-lock-icon" aria-hidden="true" />
              <input
                id="reg-password"
                type={showPassword ? "text" : "password"}
                name="password"
                value={form.password}
                onChange={handleChange}
                placeholder="Create password"
                autoComplete="new-password"
                disabled={loading || googleLoading}
              />
              <button
                type="button"
                className="register-eye-icon"
                onClick={() => setShowPassword(!showPassword)}
                aria-label={showPassword ? "Hide password" : "Show password"}
                tabIndex={0}
                style={{ background: "none", border: "none", padding: 0 }}
              >
                {showPassword ? <FaEyeSlash /> : <FaEye />}
              </button>
            </div>

            {/* Password Requirements Meter */}
            <div
              className={`password-requirements ${passwordStrength.toLowerCase()}`}
              aria-live="polite"
            >
              <p>
                Password strength:{" "}
                <strong>{passwordStrength || "Start typing"}</strong>
              </p>
              <ul>
                {passwordRules.map(([label, passed]) => (
                  <li key={label} className={passed ? "passed" : ""}>
                    {passed ? "✓" : "×"} {label}
                  </li>
                ))}
              </ul>
            </div>

            <label htmlFor="reg-confirm">Confirm Password</label>
            <div className="register-password-box">
              <FaLock className="register-lock-icon" aria-hidden="true" />
              <input
                id="reg-confirm"
                type={showConfirmPassword ? "text" : "password"}
                name="confirmPassword"
                value={form.confirmPassword}
                onChange={handleChange}
                placeholder="Confirm password"
                autoComplete="new-password"
                disabled={loading || googleLoading}
              />
              <button
                type="button"
                className="register-eye-icon"
                onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                aria-label={
                  showConfirmPassword
                    ? "Hide confirm password"
                    : "Show confirm password"
                }
                tabIndex={0}
                style={{ background: "none", border: "none", padding: 0 }}
              >
                {showConfirmPassword ? <FaEyeSlash /> : <FaEye />}
              </button>
            </div>

            {/* Terms Checkbox */}
            <div className="signup-terms">
              <input
                id="reg-terms"
                type="checkbox"
                name="acceptedTerms"
                checked={form.acceptedTerms}
                onChange={handleChange}
                disabled={loading || googleLoading}
              />
              <label
                htmlFor="reg-terms"
                style={{
                  display: "inline",
                  margin: 0,
                  fontSize: "13px",
                  fontWeight: "normal",
                  cursor: "pointer",
                }}
              >
                I agree to the <Link to="/terms">Terms of Service</Link> and{" "}
                <Link to="/privacy">Privacy Policy</Link>
              </label>
            </div>

            {/* Create Account Action */}
            <button
              type="submit"
              className="signup-btn"
              disabled={loading || googleLoading}
            >
              {loading ? "Creating Account..." : "Create Account →"}
            </button>
          </form>

          {/* Divider */}
          <div className="signup-divider" aria-hidden="true">
            <span>OR</span>
          </div>

          {/* Continue with Google */}
          <button
            type="button"
            className="google-signup-btn"
            onClick={handleGoogleSignup}
            disabled={loading || googleLoading}
          >
            <FaGoogle className="google-signup-btn-icon" aria-hidden="true" />
            <span>
              {googleLoading
                ? "Connecting to Google..."
                : "Continue with Google"}
            </span>
          </button>

          {/* Already have an account link */}
          <p className="signup-switch-link">
            Already have an account? <Link to="/login">Log in</Link>
          </p>
        </div>

        {/* Right Column: Why Choose SubSense AI? */}
        <div className="signup-info-card">
          <div className="info-card-header">
            <h2>
              Why Choose <span>SubSense AI</span>?
            </h2>
            <p className="info-card-subtitle">
              A smarter way to track, manage, and save on your subscriptions.
            </p>
          </div>

          {/* Central Soft Purple 3D Fintech Illustration */}
          <div className="reg-illustration" aria-hidden="true">
            {/* Floating Renewal Calendar Badge */}
            <div className="reg-float-badge reg-badge-calendar">
              <svg viewBox="0 0 24 24" fill="none">
                <rect
                  x="3.5"
                  y="5.5"
                  width="17"
                  height="15"
                  rx="3"
                  fill="#faf5ff"
                  stroke="#7c3aed"
                  strokeWidth="1.8"
                />
                <path d="M3.5 10H20.5" stroke="#9333ea" strokeWidth="1.6" />
                <path
                  d="M8 3.5V6.5M16 3.5V6.5"
                  stroke="#6d28d9"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                />
                <circle cx="9.5" cy="14" r="1.4" fill="#c084fc" />
                <circle cx="14.5" cy="14" r="1.6" fill="#7c3aed" />
                <circle cx="12" cy="17" r="1.3" fill="#f59e0b" />
              </svg>
            </div>

            {/* Floating Notification Bell Badge */}
            <div className="reg-float-badge reg-badge-bell">
              <svg viewBox="0 0 24 24" fill="none">
                <path
                  d="M15 17H9M18 17V11C18 7.686 15.314 5 12 5C8.686 5 6 7.686 6 11V17L4.5 18.5H19.5L18 17Z"
                  stroke="#7c3aed"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <path
                  d="M10.5 20.5C10.9 21.1 11.4 21.5 12 21.5C12.6 21.5 13.1 21.1 13.5 20.5"
                  stroke="#6d28d9"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                />
                <circle cx="17.5" cy="6.5" r="3" fill="#f59e0b" stroke="#ffffff" strokeWidth="1.2" />
              </svg>
            </div>

            {/* Laptop / Subscription Dashboard Frame */}
            <div className="reg-laptop">
              <div className="reg-laptop-screen">
                <div className="reg-screen-topbar">
                  <div className="reg-screen-dots">
                    <span />
                    <span />
                    <span />
                  </div>
                  <span className="reg-screen-tag">AI Guard Active</span>
                </div>

                <div className="reg-screen-body">
                  {/* Tracked Subscription Rows */}
                  <div className="reg-sub-list">
                    <div className="reg-sub-row">
                      <span className="reg-sub-dot dot-purple" />
                      <span className="reg-sub-name">StreamPlus</span>
                      <span className="reg-sub-status">Tracked</span>
                      <span className="reg-sub-price">$15.99</span>
                    </div>
                    <div className="reg-sub-row">
                      <span className="reg-sub-dot dot-violet" />
                      <span className="reg-sub-name">CloudDrive</span>
                      <span className="reg-sub-status">Synced</span>
                      <span className="reg-sub-price">$9.99</span>
                    </div>
                    <div className="reg-sub-row">
                      <span className="reg-sub-dot dot-amber" />
                      <span className="reg-sub-name">DesignSuite</span>
                      <span className="reg-sub-status warn">Price Hike</span>
                      <span className="reg-sub-price">$24.00</span>
                    </div>
                  </div>

                  {/* Mini Spending Analytics Chart */}
                  <div className="reg-mini-analytics">
                    <div className="reg-analytics-head">
                      <span>Monthly Spend</span>
                      <strong>-22%</strong>
                    </div>
                    <svg viewBox="0 0 110 48" fill="none">
                      <defs>
                        <linearGradient id="regChartFill" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor="#9333ea" stopOpacity="0.28" />
                          <stop offset="100%" stopColor="#e5d8fa" stopOpacity="0.02" />
                        </linearGradient>
                      </defs>
                      <path
                        d="M4 38 L24 30 L44 33 L64 20 L84 23 L106 10 L106 46 L4 46 Z"
                        fill="url(#regChartFill)"
                      />
                      <path
                        d="M4 38 L24 30 L44 33 L64 20 L84 23 L106 10"
                        stroke="#7c3aed"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                      <circle cx="64" cy="20" r="2.5" fill="#9333ea" />
                      <circle cx="106" cy="10" r="3" fill="#7c3aed" stroke="#ffffff" strokeWidth="1" />
                    </svg>
                  </div>
                </div>
              </div>
              <div className="reg-laptop-base" />
            </div>

            {/* Savings Coins */}
            <div className="reg-savings-coins">
              <svg viewBox="0 0 84 70" fill="none">
                <defs>
                  <linearGradient id="regCoinFace" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0%" stopColor="#fde68a" />
                    <stop offset="55%" stopColor="#fbbf24" />
                    <stop offset="100%" stopColor="#d97706" />
                  </linearGradient>
                  <linearGradient id="regCoinRim" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" stopColor="#b45309" />
                    <stop offset="50%" stopColor="#f59e0b" />
                    <stop offset="100%" stopColor="#92400e" />
                  </linearGradient>
                </defs>
                <ellipse cx="28" cy="52" rx="19" ry="7" fill="url(#regCoinRim)" />
                <ellipse cx="28" cy="47" rx="19" ry="7" fill="url(#regCoinFace)" stroke="#fef3c7" strokeWidth="1" />
                <ellipse cx="30" cy="42" rx="19" ry="7" fill="url(#regCoinRim)" />
                <ellipse cx="30" cy="37" rx="19" ry="7" fill="url(#regCoinFace)" stroke="#fef3c7" strokeWidth="1" />
                <circle cx="58" cy="33" r="16" fill="url(#regCoinRim)" />
                <circle cx="56" cy="31" r="16" fill="url(#regCoinFace)" stroke="#fef3c7" strokeWidth="1.3" />
                <text
                  x="56"
                  y="36"
                  textAnchor="middle"
                  fill="#78350f"
                  fontSize="13"
                  fontWeight="800"
                  fontFamily="Inter, sans-serif"
                >
                  $
                </text>
              </svg>
            </div>
          </div>

          {/* 2x2 Feature Cards Grid */}
          <div className="signup-feature-grid">
            <div className="signup-feature-item">
              <span className="feature-icon-badge" aria-hidden="true">
                <FaShieldAlt />
              </span>
              <h3>Secure &amp; Private</h3>
              <p>Your data is encrypted and always protected.</p>
            </div>

            <div className="signup-feature-item">
              <span className="feature-icon-badge" aria-hidden="true">
                <FaBolt />
              </span>
              <h3>AI Detection</h3>
              <p>Automatically finds recurring subscriptions.</p>
            </div>

            <div className="signup-feature-item">
              <span className="feature-icon-badge" aria-hidden="true">
                <FaBell />
              </span>
              <h3>Renewal Alerts</h3>
              <p>Get timely reminders before you&apos;re charged.</p>
            </div>

            <div className="signup-feature-item">
              <span className="feature-icon-badge" aria-hidden="true">
                <FaCoins />
              </span>
              <h3>Save More</h3>
              <p>Spot unused subscriptions and cut unnecessary costs.</p>
            </div>
          </div>
        </div>
      </div>

      {/* Clean White Footer */}
      <footer className="register-footer">
        <div className="register-footer-inner">
          <div className="register-footer-col">
            <h3>
              <Link to="/terms">
                <FaFileContract aria-hidden="true" /> Terms
              </Link>
            </h3>
            <p>Rules for using SubSense AI.</p>
          </div>
          <div className="register-footer-col">
            <h3>
              <Link to="/privacy">
                <FaLock aria-hidden="true" /> Privacy
              </Link>
            </h3>
            <p>Your information is secure and private.</p>
          </div>
          <div className="register-footer-col">
            <h3>
              <FaEnvelope aria-hidden="true" /> Support
            </h3>
            <p>
              <a href="mailto:support@subsense.ai">support@subsense.ai</a>
            </p>
          </div>
          <div className="register-footer-col register-social">
            <h3>Community</h3>
            <div className="register-social-links">
              <a
                href="https://linkedin.com"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="LinkedIn"
              >
                <FaLinkedinIn />
              </a>
              <a
                href="https://twitter.com"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Twitter"
              >
                <FaTwitter />
              </a>
              <a
                href="https://facebook.com"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="Facebook"
              >
                <FaFacebookF />
              </a>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
