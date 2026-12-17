import API_URL from "../config/api";
import { authFetch, refreshAccessToken, logoutUser, restoreSession } from "./apiClient";

export { refreshAccessToken, logoutUser, restoreSession };

export async function registerUser(userData) {
  const response = await fetch(
    `${API_URL}/auth/register`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(userData),
      credentials: "include",
    }
  );

  const data = await response.json();

  if (!response.ok) {
    const error = new Error(data.message || data.error || "Registration failed");
    if (data.code) error.code = data.code;
    throw error;
  }

  return data;
}

export async function loginUser(userData) {
  const response = await fetch(
    `${API_URL}/auth/login`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(userData),
      credentials: "include",
    }
  );

  const data = await response.json();

  if (!response.ok) {
    const error = new Error(data.message || data.error || "Login failed");
    if (data.code) error.code = data.code;
    throw error;
  }

  return data;
}

async function authenticatedRequest(path, options = {}) {
  const response = await authFetch(`${API_URL}/auth${path}`, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.message || data.error || "Request failed");
  return data;
}

export const updateProfile = (name) => authenticatedRequest("/profile", { method: "PATCH", body: JSON.stringify({ name }) });
async function authenticatedAction(path, options = {}) {
  const response = await authFetch(`${API_URL}/auth${path}`, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.message || data.error || "Request failed.");
    Object.assign(error, data);
    throw error;
  }
  return data;
}
export const getAccountSecurity = () => authenticatedAction("/account-security");
export const getSourcePreferences = () => authenticatedAction("/source-preferences");
export const saveSourcePreferences = (sources) => authenticatedAction("/source-preferences", {
  method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sources }),
});
export const getTwoFactorStatus = () => authenticatedAction("/2fa/status");
export const startTwoFactorSetup = () => authenticatedAction("/2fa/setup", { method: "POST" });
export const verifyTwoFactorSetup = (challenge, code) => authenticatedAction("/2fa/verify-setup", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ challenge, code }),
});
export const disableTwoFactor = (currentPassword) => authenticatedAction("/2fa/disable", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ current_password: currentPassword }),
});
export const verifyTwoFactorDisable = (challenge, code) => authenticatedAction("/2fa/verify-disable", {
  method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ challenge, code }),
});
export const resendTwoFactorCode = (challenge) => fetch(`${API_URL}/auth/2fa/resend`, {
  method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ challenge }),
}).then(async (response) => {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) { const error = new Error(data.message || "Unable to resend the code."); Object.assign(error, data); throw error; }
  return data;
});
export async function verifyTwoFactorLogin(challenge, code) {
  const response = await fetch(`${API_URL}/auth/2fa/verify-login`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ challenge, code }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) { const error = new Error(data.message || "Unable to verify the email code."); Object.assign(error, data); throw error; }
  return data;
}
export const getActiveSessions = () => authenticatedAction("/sessions");
export const revokeSession = (id) => authenticatedAction(`/sessions/${encodeURIComponent(id)}`, { method: "DELETE" });
export const logoutAllSessions = () => authenticatedAction("/logout-all", { method: "POST" });
export const changePassword = (currentPassword, newPassword) => authenticatedAction("/change-password", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ currentPassword, newPassword }),
});
export const requestSetPassword = () => authenticatedAction("/set-password/request", { method: "POST" });
export const validateSetPasswordToken = async (token) => {
  const response = await fetch(`${API_URL}/auth/validate-set-password-token?token=${encodeURIComponent(token)}`);
  return response.json().catch(() => ({}));
};
export const setPassword = (token, password) => publicRequest("/set-password", { token, password });
export const deleteScannedData = () => authenticatedRequest("/scanned-data", { method: "DELETE" });
export const deleteAccount = () => authenticatedRequest("/account", { method: "DELETE", body: JSON.stringify({ confirmation: "DELETE" }) });
export const verifyEmail = (token) => publicRequest("/verify-email", { token });
export const resendVerification = (email) => publicRequest("/resend-verification", { email });
export const forgotPassword = (email) => publicRequest("/forgot-password", { email });
export const resetPassword = (token, password) => publicRequest("/reset-password", { token, password });
export const validateResetToken = async (token) => {
  const response = await fetch(`${API_URL}/auth/validate-reset-token?token=${encodeURIComponent(token)}`);
  return response.json();
};

export async function checkRegistrationStatus(regRef, email) {
  const params = new URLSearchParams();
  if (regRef) params.append("ref", regRef);
  if (email) params.append("email", email);

  const response = await fetch(`${API_URL}/auth/registration-status?${params.toString()}`, {
    method: "GET",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
  });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.message || data.error || "Status check failed");
    if (data.error) error.code = data.error;
    if (data.expired) error.expired = true;
    throw error;
  }
  return data;
}

export async function checkPasswordResetStatus(resetRef, email) {
  const params = new URLSearchParams();
  if (resetRef) params.append("ref", resetRef);
  if (email) params.append("email", email);

  const response = await fetch(`${API_URL}/auth/password-reset-status?${params.toString()}`, {
    method: "GET",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
  });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.message || data.error || "Status check failed");
    if (data.error) error.code = data.error;
    if (data.expired) error.expired = true;
    throw error;
  }
  return data;
}

export async function changeEmail({ newEmail, regRef }) {
  let token = null;
  try {
    token = localStorage.getItem("token") || sessionStorage.getItem("token");
  } catch {}

  const headers = { "Content-Type": "application/json" };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const response = await fetch(`${API_URL}/auth/change-email`, {
    method: "PUT",
    credentials: "include",
    headers,
    body: JSON.stringify({ newEmail, regRef }),
  });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.message || data.error || "Failed to update email address");
    if (data.code) error.code = data.code;
    throw error;
  }
  return data;
}

async function publicRequest(path, body) {
  const response = await fetch(`${API_URL}/auth${path}`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.message || data.error || "Request failed");
    if (data.code) error.code = data.code;
    if (data.retryAfter) error.retryAfter = data.retryAfter;
    if (data.deliveryStatus) error.deliveryStatus = data.deliveryStatus;
    if (data.emailDeliveryFailed !== undefined) error.emailDeliveryFailed = data.emailDeliveryFailed;
    throw error;
  }
  return data;
}
