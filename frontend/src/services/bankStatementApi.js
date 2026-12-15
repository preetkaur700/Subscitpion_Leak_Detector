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

export async function getStatementImports() {
  const res = await authFetch(`${API}/bank/statements`);
  return handleJson(res, "Unable to load statement import history");
}

export async function uploadBankStatement(file) {
  const formData = new FormData();
  formData.append("statement", file);
  const res = await authFetch(`${API}/bank/statements/upload`, {
    method: "POST",
    body: formData,
  });
  return handleJson(res, "Failed to parse bank statement");
}

export async function getPendingStatementImport(importId) {
  const res = await authFetch(`${API}/bank/statements/${importId}`);
  return handleJson(res, "Unable to load pending statement review");
}

export async function confirmBankStatementImport(importId, payload) {
  const res = await authFetch(`${API}/bank/statements/${importId}/confirm`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return handleJson(res, "Failed to import bank statement transactions");
}

export async function cancelBankStatementImport(importId) {
  const res = await authFetch(`${API}/bank/statements/${importId}`, {
    method: "DELETE",
  });
  return handleJson(res, "Failed to cancel pending statement import");
}
