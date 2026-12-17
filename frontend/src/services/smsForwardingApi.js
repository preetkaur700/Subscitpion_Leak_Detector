import API from "../config/api";
import { authFetch } from "./apiClient";

async function request(path, options = {}) {
  const response = await authFetch(`${API}/sms/forwarding${path}`, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "SMS forwarding is temporarily unavailable.");
  return data;
}

export function getSmsForwardingStatus() {
  return request("/status");
}

export function setupSmsForwarding(method) {
  return request("/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ method }),
  });
}

export function verifySmsForwarding() {
  return request("/verify", { method: "POST" });
}

export function disconnectSmsForwarding() {
  return request("/disconnect", { method: "DELETE" });
}
