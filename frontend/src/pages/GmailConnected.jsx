import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { FaCheckCircle, FaArrowRight } from "react-icons/fa";
import { getGmailStatus, syncGmailSubscriptions } from "../services/gmailApi";

export default function GmailConnected() {
  const navigate = useNavigate();
  const [status, setStatus] = useState("syncing"); // "syncing" | "done" | "error"
  const [message, setMessage] = useState("Gmail connected! Scanning inbox for subscriptions & payments...");
  const [detectedCount, setDetectedCount] = useState(0);

  useEffect(() => {
    let timeoutId;
    getGmailStatus()
      .then((gmailStatus) => {
        const connectedAccount = gmailStatus?.active_account || gmailStatus?.email;
        sessionStorage.removeItem("subsense-gmail-connect-pending");
        if (connectedAccount) {
          localStorage.setItem("subsense-selected-account", connectedAccount);
          window.dispatchEvent(new Event("subsense-account-changed"));
          return syncGmailSubscriptions(connectedAccount);
        }
        return syncGmailSubscriptions();
      })
      .then((data) => {
        const count = data?.payments_detected ?? data?.data?.payments_detected ?? 0;
        setDetectedCount(count);
        setStatus("done");
        setMessage(`Scan complete! Found ${count} subscription & payment record(s). Moving to your dashboard...`);
        timeoutId = setTimeout(() => {
          navigate("/dashboard");
        }, 1500);
      })
      .catch((err) => {
        setStatus("error");
        setMessage(err.message || "Failed to scan emails. You can re-scan anytime from settings.");
        timeoutId = setTimeout(() => {
          navigate("/dashboard");
        }, 2200);
      });

    return () => {
      if (timeoutId) clearTimeout(timeoutId);
    };
  }, [navigate]);

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        justifyContent: "center",
        alignItems: "center",
        background: "var(--theme-bg, #F5F8FF)",
        color: "var(--theme-text, #171329)",
        fontFamily: "'Inter', sans-serif",
        padding: "20px",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: "460px",
          padding: "36px 32px",
          background: "var(--theme-surface, #FFFFFF)",
          borderRadius: "18px",
          border: "1px solid var(--theme-border, #E9DDFB)",
          boxShadow: "0 14px 40px rgba(15, 23, 42, 0.08)",
          textAlign: "center",
        }}
      >
        <div
          style={{
            width: "56px",
            height: "56px",
            borderRadius: "50%",
            margin: "0 auto 20px",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background:
              status === "done"
                ? "var(--theme-light-green, #ECFDF5)"
                : status === "error"
                ? "var(--theme-light-red, #FEF2F2)"
                : "var(--theme-light-blue, #F3E8FF)",
            border:
              status === "done"
                ? "1px solid #BBF7D0"
                : status === "error"
                ? "1px solid #FECACA"
                : "1px solid #E9DDFB",
            color:
              status === "done"
                ? "var(--theme-success, #16A34A)"
                : status === "error"
                ? "var(--theme-error, #DC2626)"
                : "var(--theme-primary, #7C3AED)",
            fontSize: "24px",
          }}
        >
          {status === "done" ? (
            <FaCheckCircle />
          ) : status === "syncing" ? (
            <div
              style={{
                width: "28px",
                height: "28px",
                border: "3px solid #F3E8FF",
                borderTopColor: "#7C3AED",
                borderRadius: "50%",
                animation: "spin 0.8s linear infinite",
              }}
            />
          ) : (
            "!"
          )}
        </div>

        <h2 style={{ fontSize: "22px", fontWeight: 700, marginBottom: "10px", color: "var(--theme-text, #171329)" }}>
          {status === "done"
            ? "Sync Complete!"
            : status === "error"
            ? "Notice"
            : "Scanning Gmail Inbox..."}
        </h2>

        <p
          style={{
            fontSize: "14.5px",
            color: "var(--theme-muted, #8B8498)",
            lineHeight: "1.6",
            marginBottom: "24px",
          }}
        >
          {message}
        </p>

        <button
          type="button"
          onClick={() => navigate("/dashboard")}
          style={{
            width: "100%",
            height: "46px",
            borderRadius: "10px",
            border: "none",
            background: "linear-gradient(135deg, #8B5CF6 0%, #7C3AED 100%)",
            color: "#ffffff",
            fontSize: "14.5px",
            fontWeight: 600,
            cursor: "pointer",
            display: "inline-flex",
            alignItems: "center",
            justifyContent: "center",
            gap: "8px",
            boxShadow: "0 8px 20px rgba(124, 58, 237, 0.24)",
          }}
        >
          <span>Move to Dashboard now</span>
          <FaArrowRight />
        </button>
      </div>

      <style>{`
        @keyframes spin {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
      `}</style>
    </div>
  );
}
