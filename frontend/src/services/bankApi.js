import API from "../config/api";
import { authFetch } from "./apiClient";

async function handleJson(response, fallbackMsg) {
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(data.error || fallbackMsg);
    err.status = response.status;
    err.code = data.code;
    throw err;
  }
  return data;
}

export async function getBankProviders() {
  const res = await authFetch(`${API}/bank/providers`);
  return handleJson(res, "Unable to fetch bank providers");
}

export async function startBankConnection(payload) {
  const res = await authFetch(`${API}/bank/connect`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleJson(res, "Unable to start bank authorization");
}

export async function completeBankCallback(payload) {
  const res = await authFetch(`${API}/bank/callback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleJson(res, "Unable to verify bank authorization callback");
}

export async function getBankAccountsAndConnections() {
  const res = await authFetch(`${API}/bank/accounts`);
  return handleJson(res, "Unable to retrieve bank accounts");
}

export async function toggleBankAccountSelection(accountId, isSelected) {
  const res = await authFetch(`${API}/bank/accounts/${accountId}/selection`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ is_selected: Boolean(isSelected) }),
  });
  return handleJson(res, "Unable to update account selection");
}

export async function getBankConsents() {
  const res = await authFetch(`${API}/bank/consents`);
  return handleJson(res, "Unable to retrieve bank consents");
}

export async function syncBankAccount(payload = {}) {
  const res = await authFetch(`${API}/bank/sync`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleJson(res, "Bank synchronization failed");
}

export async function getBankTransactions() {
  const res = await authFetch(`${API}/bank/transactions`);
  return handleJson(res, "Unable to load bank transactions");
}

export async function disconnectBankConnection(connectionId) {
  const res = await authFetch(`${API}/bank/connections/${connectionId}`, {
    method: "DELETE",
  });
  return handleJson(res, "Unable to disconnect bank connection");
}
