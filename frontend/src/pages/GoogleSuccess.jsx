import { useEffect } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";

export default function GoogleSuccess() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  useEffect(() => {
    const token = searchParams.get("token");
    const email = searchParams.get("email");

    if (token) {
      localStorage.setItem("token", token);
      localStorage.removeItem("subsense-selected-account");

      let userEmail = email;
      if (!userEmail) {
        try {
          const parts = token.split(".");
          if (parts.length === 3) {
            const payload = JSON.parse(
              atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"))
            );
            if (payload.email) {
              userEmail = payload.email;
            }
          }
        } catch {}
      }

      if (userEmail) {
        localStorage.setItem("email", userEmail);
      }

      window.dispatchEvent(
        new CustomEvent("subsense-token-refreshed", { detail: token })
      );

      navigate("/dashboard", { replace: true });
    } else {
      navigate("/login", { replace: true });
    }
  }, [navigate, searchParams]);

  return (
    <div
      style={{
        height: "100vh",
        display: "flex",
        justifyContent: "center",
        alignItems: "center",
        color: "var(--theme-text, #171329)",
        background: "var(--theme-bg, #F5F8FF)",
        fontFamily: "'Inter', sans-serif",
      }}
    >
      <h2>Signing in...</h2>
    </div>
  );
}
