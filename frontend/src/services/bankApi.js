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

export async function getBankTransactions() {
  const res = await authFetch(`${API}/bank/transactions`);
  return handleJson(res, "Unable to load bank transactions");
}
