import API from "../config/api";
import { authFetch } from "./apiClient";

export async function getGmailStatus() {
  const response = await authFetch(`${API}/gmail/status`);
  if (!response.ok) throw new Error("Unable to check Gmail connection");
  return response.json();
}

export async function startGmailConnection(options = {}) {
  // Clear cached account selection so newly connected Gmail becomes the active view
  localStorage.removeItem("subsense-selected-account");
  sessionStorage.setItem("subsense-gmail-connect-pending", "1");

  const params = new URLSearchParams();
  if (options.reconnect) params.set("reconnect", "true");
  if (options.prompt) params.set("prompt", options.prompt);
  const query = params.toString() ? `?${params.toString()}` : "";
  const response = await authFetch(`${API}/gmail/connect${query}`);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Unable to start Gmail connection");
  return data;
}

export async function syncGmailSubscriptions(accountOrConnectionId = null, options = {}) {
  const body = {};
  if (accountOrConnectionId) {
    if (typeof accountOrConnectionId === "number" || /^\d+$/.test(String(accountOrConnectionId).trim())) {
      body.connectionId = Number(accountOrConnectionId);
    } else if (accountOrConnectionId === "all") {
      body.account = "all";
    } else if (typeof accountOrConnectionId === "string") {
      body.account = accountOrConnectionId.trim();
      body.email = accountOrConnectionId.trim();
    }
  }
  // Manual scans/refreshes safely reprocess missed historical emails (already-completed ones are skipped)
  body.reprocess = options?.reprocess !== undefined ? Boolean(options.reprocess) : true;

  const response = await authFetch(`${API}/gmail/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || data.message || "Unable to scan Gmail");
    error.status = response.status;
    error.code = data.code;
    error.connection_id = data.connection_id;
    error.email = data.email;
    error.results = data.results;
    throw error;
  }
  return data;
}

export async function getConnectedAccounts() {
  const response = await authFetch(`${API}/gmail/accounts`);
  if (!response.ok) throw new Error("Unable to fetch connected Gmail accounts");
  return response.json();
}

export async function selectGmailAccount(email) {
  const response = await authFetch(`${API}/gmail/select-account`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Unable to switch Gmail account");
  return data;
}

export async function disconnectGmail(email = null) {
  const response = await authFetch(`${API}/gmail/disconnect`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email }),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Unable to disconnect Gmail");
  return data;
}
















