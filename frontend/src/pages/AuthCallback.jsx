import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "../hooks/useAuth";
import { getGmailStatus } from "../services/gmailApi";

export default function AuthCallback() {
  const navigate = useNavigate();
  const { login } = useAuth();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get("token");

    if (token) {
      login(token);
      getGmailStatus()
        .then((status) => {
          if (status?.connected) {
            navigate("/dashboard", { replace: true });
          } else {
            navigate("/connect-gmail", { replace: true });
          }
        })
        .catch(() => {
          navigate("/connect-gmail", { replace: true });
        });
    } else {
      navigate("/login?error=auth_failed", { replace: true });
    }
  }, [login, navigate]);

  return (
    <div className="status-message">
      <p>Signing you in...</p>
    </div>
  );
}
