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

export function enableManualUsageTracking(subscriptionId) {
  return request(`${API}/usage/subscriptions/${subscriptionId}/tracking`, { method: "POST" });
}

export function recordUsageActivity(subscriptionId, activity) {
  return request(`${API}/usage/subscriptions/${subscriptionId}/events`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(activity),
  });
}
