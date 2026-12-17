import { useNavigate, useSearchParams } from "react-router-dom";
import { FaShieldAlt } from "react-icons/fa";
import Navbar from "../components/Navbar";
import "../styles/auth-security.css";

export default function SecuritySetup() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const email = params.get("email") || "";

  const continueToLogin = (setup) => {
    const query = new URLSearchParams({ verified: "true" });
    if (email) query.set("email", email);
    if (setup) query.set("securitySetup", "setup");
    navigate(`/login?${query.toString()}`, { replace: true });
  };

  return (
    <>
      <Navbar />
      <main className="security-auth" style={{ paddingTop: "80px" }}>
        <section className="verified-success-banner">
          <div className="verified-icon-circle" aria-hidden="true"><FaShieldAlt /></div>
          <h1 style={{ color: "#171329", fontSize: "26px", fontWeight: "800", marginBottom: "12px" }}>
            Secure Your Account with Email OTP Two-Factor Authentication
          </h1>
          <p style={{ color: "#8B8498", fontSize: "14px", lineHeight: "1.6", marginBottom: "24px" }}>
            Add an extra layer of protection to your SubSense AI account. We’ll email you a one-time code when you sign in. You can enable it now or skip and turn it on later in Settings.
          </p>
          {email && <p style={{ color: "#7C3AED", fontSize: "13px", fontWeight: "600" }}>{email}</p>}
          <button type="button" onClick={() => continueToLogin(true)} style={{ width: "100%", display: "block", marginBottom: "10px" }}>
            Enable Email OTP Two-Factor Authentication
          </button>
          <button type="button" onClick={() => continueToLogin(false)} style={{ width: "100%", display: "block", background: "#FFFFFF", border: "1px solid #E9DDFB", color: "#171329", boxShadow: "none" }}>
            Skip for Now
          </button>
        </section>
      </main>
    </>
  );
}
