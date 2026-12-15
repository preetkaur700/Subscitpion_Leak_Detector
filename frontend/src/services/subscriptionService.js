import API from "../config/api";
import { authFetch } from "./apiClient";

/**
 * Frontend Subscription Service (Phase 2 Multi-Source + Historical Recovery Architecture)
 *
 * Exposes unified APIs for:
 * - GET /api/subscriptions (with source and status filtering)
 * - GET /api/subscriptions/sources (dynamic list of registered sources)
 * - GET /api/subscriptions/matches (candidate cross-source duplicate matches)
 * - POST /api/subscriptions (create subscription from any source)
 * - PUT /api/subscriptions/:id (update subscription)
 * - DELETE /api/subscriptions/:id (remove subscription)
 * - GET /api/subscriptions/historical (historical recovery report & timeline)
 * - POST /api/subscriptions/historical/scan (start background historical Gmail scan)
 * - GET /api/subscriptions/historical/scan/status (poll scan job progress)
 * - POST /api/subscriptions/historical/:id/verify (verify/cancel/restore status)
 */

async function parseErrorAndThrow(res, fallbackMessage, options = {}) {
  const errorData = await res.json().catch(() => ({}));
  const err = new Error(
    errorData.error || errorData.message || fallbackMessage
  );
  err.status = res.status;
  if (errorData.code) err.code = errorData.code;
  if (options.attachData) err.data = errorData;
  throw err;
}

export async function getSubscriptions(options = {}) {
  const params = new URLSearchParams();
  if (options.account) params.set("account", options.account);
  if (options.source && options.source !== "all") {
    params.set("source", options.source);
  }
  if (options.status && options.status !== "all") {
    params.set("status", options.status);
  }

  const qs = params.toString();
  const url = qs ? `${API}/subscriptions?${qs}` : `${API}/subscriptions`;

  const res = await authFetch(url, {
    signal: options.signal,
  });

  if (!res.ok) {
    await parseErrorAndThrow(res, `Failed to fetch subscriptions (${res.status})`, {
      attachData: true,
    });
  }

  return res.json();
}

export async function getSupportedSources() {
  const res = await authFetch(`${API}/subscriptions/sources`);
  if (!res.ok) {
    await parseErrorAndThrow(res, "Failed to fetch supported sources");
  }
  return res.json();
}

export async function getCrossSourceMatches(options = {}) {
  const params = new URLSearchParams();
  if (options.account) params.set("account", options.account);
  const query = params.toString();
  const res = await authFetch(`${API}/subscriptions/matches${query ? `?${query}` : ""}`, {
    signal: options.signal,
  });
  if (!res.ok) {
    await parseErrorAndThrow(res, "Failed to evaluate cross-source matches");
  }
  return res.json();
}

export async function createSubscription(payload) {
  const res = await authFetch(`${API}/subscriptions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    await parseErrorAndThrow(res, "Failed to create subscription");
  }
  return res.json();
}

export async function confirmPotentialRecurringSubscription(payload) {
  const res = await authFetch(`${API}/subscriptions/confirm-potential-recurring`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    await parseErrorAndThrow(res, "Failed to confirm and track subscription", {
      attachData: true,
    });
  }
  return res.json();
}

export async function updateSubscription(id, updates) {
  const res = await authFetch(`${API}/subscriptions/${id}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(updates),
  });

  if (!res.ok) {
    await parseErrorAndThrow(res, "Failed to update subscription");
  }
  return res.json();
}

export async function deleteSubscription(id) {
  const res = await authFetch(`${API}/subscriptions/${id}`, {
    method: "DELETE",
  });

  if (!res.ok) {
    await parseErrorAndThrow(res, "Failed to delete subscription");
  }
  return res.json();
}

export async function getSourceStatuses() {
  const res = await authFetch(`${API}/subscriptions/sources/status`);
  if (!res.ok) {
    await parseErrorAndThrow(res, "Failed to fetch source connection statuses");
  }
  return res.json();
}

export async function syncSource(source, payload = {}) {
  const sourceParam = String(source || "").toLowerCase().replace(/_/g, "-");
  const res = await authFetch(`${API}/subscriptions/sync/${sourceParam}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!res.ok) {
    await parseErrorAndThrow(res, `Failed to sync ${source}`);
  }
  return res.json();
}

export async function disconnectSource(source) {
  const sourceParam = String(source || "").toLowerCase().replace(/_/g, "-");
  const res = await authFetch(`${API}/subscriptions/sources/${sourceParam}`, {
    method: "DELETE",
  });

  if (!res.ok) {
    await parseErrorAndThrow(res, `Failed to disconnect ${source}`);
  }
  return res.json();
}

export async function getHistoricalSubscriptions(options = {}) {
  const params = new URLSearchParams();
  if (options.account) params.set("account", options.account);
  if (options.status && options.status !== "all") params.set("status", options.status);
  if (options.baseCurrency) params.set("base_currency", options.baseCurrency);

  const qs = params.toString();
  const res = await authFetch(`${API}/subscriptions/historical${qs ? `?${qs}` : ""}`, {
    signal: options.signal,
  });

  if (!res.ok) {
    await parseErrorAndThrow(res, "Failed to load historical subscriptions");
  }
  return res.json();
}

export async function startHistoricalGmailScan(options = {}) {
  const res = await authFetch(`${API}/subscriptions/historical/scan`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      lookbackMonths: options.lookbackMonths || 24,
      account: options.account || null,
      afterDate: options.afterDate || null,
      beforeDate: options.beforeDate || null,
      retryJobId: options.retryJobId || null,
    }),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.message || data.error || "Failed to start historical scan");
    err.status = res.status;
    err.code = data.code;
    throw err;
  }
  return data;
}

export async function getHistoricalScanStatus(jobId = null) {
  const qs = jobId ? `?jobId=${encodeURIComponent(jobId)}` : "";
  const res = await authFetch(`${API}/subscriptions/historical/scan/status${qs}`);
  if (!res.ok) {
    throw new Error("Unable to fetch historical scan status");
  }
  return res.json();
}

export async function verifyHistoricalSubscription(subscriptionId, payload = {}) {
  const res = await authFetch(`${API}/subscriptions/historical/${subscriptionId}/verify`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || "Failed to verify subscription status");
  }
  return data;
}
