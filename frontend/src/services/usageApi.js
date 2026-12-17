import API from "../config/api";
import { authFetch } from "./apiClient";

async function request(url, options) {
  const response = await authFetch(url, options);
  if (!response.ok) {
    const payload = await response.json().catch(() => null);
    throw new Error(payload?.error || "Unable to update subscription usage data.");
  }
  return response.json();
}

export function getUsageAnalytics(period = "30") {
  const query = new URLSearchParams({ period });
  return request(`${API}/usage/analytics?${query}`);
}

export function getUsageTrackerStatus() {
  return request(`${API}/usage/status`);
}

export function connectUsageTracker() {
  return request(`${API}/usage/connect`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ consent: true }),
  });
}

export function disconnectUsageTracker() { return request(`${API}/usage/disconnect`, { method: "DELETE" }); }

export function saveManualUsage(subscriptionId, usage, update = false) {
  return request(update ? `${API}/usage/${subscriptionId}` : `${API}/usage/manual`, {
    method: update ? "PUT" : "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subscription_id: subscriptionId, ...usage }),
  });
}

export function deleteManualUsage(subscriptionId) {
  return request(`${API}/usage/${subscriptionId}`, { method: "DELETE" });
}
