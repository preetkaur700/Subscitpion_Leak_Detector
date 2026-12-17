import API_URL from "../config/api";

let refreshPromise = null;

/**
 * Checks if a JWT token is expired or will expire within bufferSeconds.
 * @param {string} token
 * @param {number} bufferSeconds
 * @returns {boolean}
 */
export function isTokenExpired(token, bufferSeconds = 30) {
  if (!token || typeof token !== "string") return true;
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return true;
    const payload = JSON.parse(
      atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"))
    );
    if (!payload.exp) return false;
    const now = Math.floor(Date.now() / 1000);
    return payload.exp - now <= bufferSeconds;
  } catch {
    return true;
  }
}

/**
 * Refresh access token using HttpOnly subsense_refresh cookie.
 * Deduplicates concurrent requests so only one refresh call is made at a time.
 * @returns {Promise<string|null>} The new access token, or null if refresh failed.
 */
export async function refreshAccessToken() {
  if (refreshPromise) {
    return refreshPromise;
  }

  refreshPromise = (async () => {
    try {
      const response = await fetch(`${API_URL}/auth/refresh`, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
        },
      });

      if (!response.ok) {
        // Refresh token is expired, revoked, or missing
        if (response.status === 401) {
          localStorage.removeItem("token");
          window.dispatchEvent(new CustomEvent("subsense-session-expired"));
        }
        return null;
      }

      const data = await response.json();
      if (data.success && data.token) {
        localStorage.setItem("token", data.token);
        window.dispatchEvent(
          new CustomEvent("subsense-token-refreshed", { detail: data.token })
        );
        return data.token;
      }

      localStorage.removeItem("token");
      window.dispatchEvent(new CustomEvent("subsense-session-expired"));
      return null;
    } catch (err) {
      console.error("Token refresh network error:", err);
      return null;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
}

/**
 * Restore user session on application load or page reload.
 * If token is missing or expired, attempts refresh using the HttpOnly cookie.
 * @returns {Promise<string|null>} Active access token or null
 */
export async function restoreSession() {
  const currentToken = localStorage.getItem("token");
  if (currentToken && !isTokenExpired(currentToken, 10)) {
    return currentToken;
  }

  // Attempt refresh using HttpOnly cookie
  const refreshedToken = await refreshAccessToken();
  return refreshedToken;
}

/**
 * Perform a clean, secure logout by notifying the backend to revoke the session
 * and clear the HttpOnly cookie, followed by clearing frontend state.
 * @param {object} [options={}]
 * @param {boolean} [options.skipRedirect=false]
 * @param {string} [options.redirectUrl]
 */
export async function logoutUser(options = {}) {
  try {
    const token = localStorage.getItem("token");
    await fetch(`${API_URL}/auth/logout`, {
      method: "POST",
      credentials: "include",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
    });
  } catch (err) {
    console.warn("Backend logout notification failed:", err);
  } finally {
    localStorage.removeItem("token");
    localStorage.removeItem("email");
    localStorage.removeItem("subsense-selected-account");
    window.dispatchEvent(new CustomEvent("subsense-session-expired"));
    if (!options.skipRedirect) {
      if (options.redirectUrl) {
        window.location.href = options.redirectUrl;
      } else {
        window.location.href = "/login";
      }
    }
  }
}

/**
 * Central authenticated fetch wrapper with automatic token management:
 * 1. Automatically attaches Authorization: Bearer <token>
 * 2. Always includes credentials: "include" for HttpOnly cookies
 * 3. On 401 Unauthorized, automatically triggers refreshAccessToken() once
 * 4. Deduplicates concurrent refresh attempts across simultaneous requests
 * 5. Retries the original request once on successful refresh
 * 6. Prevents infinite loops (max 1 retry)
 * 7. On refresh failure, clears invalid token and throws SESSION_EXPIRED error
 * 8. Respects AbortSignal from caller
 *
 * @param {string} url
 * @param {RequestInit} [options={}]
 * @param {number} [retryCount=0]
 * @returns {Promise<Response>}
 */
export async function authFetch(url, options = {}, retryCount = 0) {
  let token = localStorage.getItem("token");

  // Proactive refresh: if token is missing or expiring within 10s, refresh before sending
  if ((!token || isTokenExpired(token, 10)) && retryCount === 0) {
    const refreshed = await refreshAccessToken();
    if (refreshed) {
      token = refreshed;
    }
  }

  if (!token) {
    const error = new Error("Authentication required. Please sign in.");
    error.status = 401;
    error.code = "UNAUTHORIZED";
    throw error;
  }

  const headers = new Headers(options.headers || {});
  headers.set("Authorization", `Bearer ${token}`);

  const fetchOptions = {
    ...options,
    headers,
    credentials: "include",
  };

  const response = await fetch(url, fetchOptions);

  // If 401 Unauthorized and we haven't retried yet:
  if (response.status === 401 && retryCount === 0) {
    // If request was aborted by caller, don't attempt refresh
    if (options.signal?.aborted) {
      return response;
    }

    // Attempt token refresh
    const newToken = await refreshAccessToken();
    if (newToken) {
      // If request was aborted while refreshing, don't retry
      if (options.signal?.aborted) {
        return response;
      }

      // Retry request once with the new token
      return authFetch(url, options, retryCount + 1);
    } else {
      // Refresh failed -> session has expired
      let errorData = {};
      try {
        errorData = await response.clone().json();
      } catch {}

      const error = new Error(
        errorData.error || errorData.message || "Session expired. Please sign in again."
      );
      error.status = 401;
      error.code = "SESSION_EXPIRED";
      error.data = errorData;
      throw error;
    }
  }

  return response;
}
