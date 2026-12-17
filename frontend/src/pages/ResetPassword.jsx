import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useState, useRef, useEffect } from "react";
import { resetPassword, validateResetToken } from "../services/authApi";
import Navbar from "../components/Navbar";
import "../styles/auth-security.css";
import { FaEye, FaEyeSlash } from "react-icons/fa";

const passwordRules = (p) => [
  ["At least 8 characters", p.length >= 8],
  ["Uppercase letter", /[A-Z]/.test(p)],
  ["Lowercase letter", /[a-z]/.test(p)],
  ["Number", /\d/.test(p)],
  ["Special character", /[^A-Za-z0-9]/.test(p)],
];

export default function ResetPassword() {
  const [params] = useSearchParams();
  const navigate = useNavigate();

  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [message, setMessage] = useState("");
  const [isSuccess, setIsSuccess] = useState(false);
  const [busy, setBusy] = useState(false);
  const [validatingToken, setValidatingToken] = useState(true);
  const [tokenInvalid, setTokenInvalid] = useState(false);
  const hasSubmittedRef = useRef(false);

  useEffect(() => {
    const rawToken = params.get("token");
    if (!rawToken) {
      setValidatingToken(false);
      setTokenInvalid(true);
      setMessage("This password reset link is invalid or missing a token.");
      return;
    }

    validateResetToken(rawToken.trim())
      .then((res) => {
        if (!res?.valid) {
          setTokenInvalid(true);
          setMessage(res?.message || "This reset link is invalid or has expired. Please request a new link.");
        }
      })
      .catch(() => {
        // If network issue, allow manual form submission attempt
      })
      .finally(() => {
        setValidatingToken(false);
      });
  }, [params]);

  const rulesList = passwordRules(password);
  const passedCount = rulesList.filter(([, passed]) => passed).length;
  const strength = !password
    ? ""
    : passedCount <= 2
    ? "Weak"
    : passedCount < 5
    ? "Medium"
    : "Strong";

  async function submit(e) {
    e.preventDefault();
    if (busy || isSuccess || tokenInvalid || hasSubmittedRef.current) return;
    setMessage("");

    const token = params.get("token") ? params.get("token").trim() : "";
    if (!token) {
      setMessage("This password reset link is invalid or missing a token.");
      return;
    }

    if (passedCount !== rulesList.length) {
      setMessage(
        "Please meet all password strength requirements before proceeding."
      );
      return;
    }

    if (password !== confirm) {
      setMessage("Passwords do not match.");
      return;
    }

    hasSubmittedRef.current = true;
    setBusy(true);
    try {
      const res = await resetPassword(token, password);
      try {
        if (typeof BroadcastChannel !== "undefined") {
          const channel = new BroadcastChannel("subsense_auth_channel");
          channel.postMessage({
            type: "PASSWORD_RESET_COMPLETED",
            email: res?.email || "",
          });
          channel.close();
        }
      } catch {
        // Ignore BroadcastChannel errors in restricted contexts
      }

      setIsSuccess(true);
      setMessage("Password reset successfully! Redirecting to login...");
      const emailQuery = res?.email ? `&email=${encodeURIComponent(res.email)}` : "";
      setTimeout(() => {
        navigate(`/login?reset=true${emailQuery}`);
      }, 1500);
    } catch (err) {
      hasSubmittedRef.current = false;
      const errMsg = err.message || "Failed to reset password. Link may have expired.";
      setMessage(errMsg);
      if (errMsg.toLowerCase().includes("invalid") || errMsg.toLowerCase().includes("expired")) {
        setTokenInvalid(true);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Navbar />
      <main className="security-auth" style={{ paddingTop: "80px" }}>
        <section>
          <h1>Reset your password</h1>
          <p>Create a secure new password for your SubSense AI account.</p>

          <form onSubmit={submit} noValidate>
            {message && (
              <div
                style={{
                  padding: "12px 16px",
                  borderRadius: "8px",
                  fontSize: "13.5px",
                  marginBottom: "16px",
                  background: isSuccess ? "#ECFDF5" : "#FEF2F2",
                  border: isSuccess ? "1px solid #BBF7D0" : "1px solid #FECACA",
                  color: isSuccess ? "#16A34A" : "#DC2626",
                }}
              >
                <div>{message}</div>
                {!isSuccess && (
                  <div style={{ marginTop: "10px" }}>
                    <Link
                      to="/forgot-password"
                      style={{
                        display: "inline-block",
                        background: "none",
                        boxShadow: "none",
                        padding: 0,
                        color: "#7C3AED",
                        fontWeight: 600,
                        textDecoration: "underline",
                        fontSize: "13px",
                      }}
                    >
                      Request a new password reset link →
                    </Link>
                  </div>
                )}
              </div>
            )}

            {validatingToken ? (
              <div style={{ textAlign: "center", padding: "28px 0", color: "#8B8498" }}>
                <p style={{ margin: 0, fontSize: "14px" }}>Verifying reset link security...</p>
              </div>
            ) : tokenInvalid ? (
              <div style={{ textAlign: "center", paddingTop: "8px" }}>
                <Link
                  to="/forgot-password"
                  style={{
                    display: "inline-block",
                    padding: "12px 24px",
                    background: "linear-gradient(135deg, #8B5CF6, #7C3AED)",
                    color: "#fff",
                    borderRadius: "8px",
                    textDecoration: "none",
                    fontWeight: 600,
                    fontSize: "14px",
                    marginBottom: "16px",
                  }}
                >
                  Request a New Reset Link
                </Link>
                <div>
                  <Link
                    to="/login"
                    style={{
                      background: "none",
                      boxShadow: "none",
                      color: "#8B8498",
                      fontSize: "13px",
                      textDecoration: "none",
                    }}
                  >
                    ← Back to Login
                  </Link>
                </div>
              </div>
            ) : (
              <>
                <div style={{ position: "relative" }}>
                  <input
                    type={showPassword ? "text" : "password"}
                    placeholder="New password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    disabled={busy || isSuccess}
                    style={{ width: "100%", boxSizing: "border-box", paddingRight: "44px" }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    style={{
                      position: "absolute",
                      right: "12px",
                      top: "50%",
                      transform: "translateY(-50%)",
                      background: "none",
                      border: "none",
                      boxShadow: "none",
                      color: "#8B8498",
                      padding: 0,
                      fontSize: "16px",
                      cursor: "pointer",
                    }}
                  >
                    {showPassword ? <FaEyeSlash /> : <FaEye />}
                  </button>
                </div>

                <div style={{ position: "relative" }}>
                  <input
                    type={showConfirm ? "text" : "password"}
                    placeholder="Confirm new password"
                    value={confirm}
                    onChange={(e) => setConfirm(e.target.value)}
                    disabled={busy || isSuccess}
                    style={{ width: "100%", boxSizing: "border-box", paddingRight: "44px" }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirm(!showConfirm)}
                    aria-label={showConfirm ? "Hide confirm password" : "Show confirm password"}
                    style={{
                      position: "absolute",
                      right: "12px",
                      top: "50%",
                      transform: "translateY(-50%)",
                      background: "none",
                      border: "none",
                      boxShadow: "none",
                      color: "#8B8498",
                      padding: 0,
                      fontSize: "16px",
                      cursor: "pointer",
                    }}
                  >
                    {showConfirm ? <FaEyeSlash /> : <FaEye />}
                  </button>
                </div>

                <div style={{ marginTop: "4px" }}>
                  <p className="password-strength" style={{ margin: "4px 0", color: "#171329" }}>
                    Password strength:{" "}
                    <span
                      style={{
                        color:
                          strength === "Strong"
                            ? "#16A34A"
                            : strength === "Medium"
                            ? "#D97706"
                            : "#DC2626",
                      }}
                    >
                      {strength || "Start typing"}
                    </span>
                  </p>
                  <ul style={{ margin: "8px 0 0", paddingLeft: "18px" }}>
                    {rulesList.map(([label, passed]) => (
                      <li key={label} className={passed ? "passed" : ""}>
                        {passed ? "✓" : "×"} {label}
                      </li>
                    ))}
                  </ul>
                </div>

                <button type="submit" disabled={busy || isSuccess} style={{ marginTop: "8px" }}>
                  {busy ? "Resetting Password..." : "Reset Password"}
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
              </>
            )}
          </form>
        </section>
      </main>
    </>
  );
}
