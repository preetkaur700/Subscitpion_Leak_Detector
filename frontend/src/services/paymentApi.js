import API from "../config/api";
import { authFetch } from "./apiClient";

export async function ignorePayment(id) {
  const response = await authFetch(`${API}/payments/${id}/ignore`, {
    method: "PATCH",
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Unable to ignore payment");
  return data;
}

export async function updateSubscriptionStatus(id, status) {
  const response = await authFetch(`${API}/payments/${id}/subscription-status`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Unable to update subscription status");
  return data;
}

export async function updatePayment(id, updates) {
  const response = await authFetch(`${API}/payments/${encodeURIComponent(id)}`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(updates),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Unable to update payment");
  return data;
}

export async function getPaymentRailBreakdown({ status = "all", signal } = {}) {
  const params = new URLSearchParams();
  if (status && status !== "all") params.set("status", status);
  const qs = params.toString();
  const url = qs ? `${API}/payments/rail-breakdown?${qs}` : `${API}/payments/rail-breakdown`;
  const response = await authFetch(url, { signal });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Unable to fetch payment rail breakdown");
  return data;
}

export async function addSubscription(payload) {
  const response = await authFetch(`${API}/payments`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Unable to add subscription");
  return data;
}
