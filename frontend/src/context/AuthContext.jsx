import { createContext, useState, useEffect, useCallback } from "react";
import { isTokenExpired, restoreSession, logoutUser } from "../services/apiClient";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [token, setToken] = useState(() => localStorage.getItem("token"));
  const [email, setEmail] = useState(() => localStorage.getItem("email"));
  const [isInitializing, setIsInitializing] = useState(true);

  // Restore session on initial application mount using HttpOnly cookie if token is missing or expired
  useEffect(() => {
    let isMounted = true;
    async function initSession() {
      try {
        const activeToken = await restoreSession();
        if (activeToken && isMounted) {
          setToken(activeToken);
          const storedEmail = localStorage.getItem("email");
          if (storedEmail) {
            setEmail(storedEmail);
          } else {
            try {
              const parts = activeToken.split(".");
              if (parts.length === 3) {
                const payload = JSON.parse(
                  atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"))
                );
                if (payload.email) {
                  localStorage.setItem("email", payload.email);
                  setEmail(payload.email);
                }
              }
            } catch {}
          }
        }
      } catch {
        // network or initialization error - keep existing state
      } finally {
        if (isMounted) {
          setIsInitializing(false);
        }
      }
    }

    initSession();

    return () => {
      isMounted = false;
    };
  }, []);

  const login = useCallback((newToken, userEmail = null) => {
    localStorage.removeItem("subsense-selected-account");
    if (newToken) {
      localStorage.setItem("token", newToken);
      setToken(newToken);
    }
    if (userEmail) {
      localStorage.setItem("email", userEmail);
      setEmail(userEmail);
    } else if (newToken) {
      try {
        const parts = newToken.split(".");
        if (parts.length === 3) {
          const payload = JSON.parse(
            atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"))
          );
          if (payload.email) {
            localStorage.setItem("email", payload.email);
            setEmail(payload.email);
          }
        }
      } catch {}
    }
  }, []);

  const logout = useCallback(async () => {
    try {
      await logoutUser({ skipRedirect: true });
    } finally {
      localStorage.removeItem("token");
      localStorage.removeItem("email");
      localStorage.removeItem("subsense-selected-account");
      setToken(null);
      setEmail(null);
    }
  }, []);

  useEffect(() => {
    const handleRefreshed = (e) => {
      const refreshedToken = e.detail;
      if (refreshedToken) {
        setToken(refreshedToken);
        try {
          const parts = refreshedToken.split(".");
          if (parts.length === 3) {
            const payload = JSON.parse(
              atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"))
            );
            if (payload.email) {
              setEmail(payload.email);
              localStorage.setItem("email", payload.email);
            }
          }
        } catch {}
      }
    };

    const handleExpired = () => {
      setToken(null);
      setEmail(null);
    };

    window.addEventListener("subsense-token-refreshed", handleRefreshed);
    window.addEventListener("subsense-session-expired", handleExpired);

    return () => {
      window.removeEventListener("subsense-token-refreshed", handleRefreshed);
      window.removeEventListener("subsense-session-expired", handleExpired);
    };
  }, []);

  const value = {
    token,
    email,
    login,
    logout,
    isInitializing,
    isAuthenticated: Boolean(token && !isTokenExpired(token, 0)),
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

export default AuthContext;
