import API from "../config/api";
import { authFetch } from "./apiClient";

async function parse(response) {
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "SMS analysis is temporarily unavailable. Please try again.");
  return data;
}

export async function analyzeSms(text, sender = "") {
  return parse(
    await authFetch(`${API}/sms/parse`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, ...(sender ? { sender } : {}) }),
    })
  );
}

export async function analyzeSmsImage(file) {
  const form = new FormData();
  form.append("image", file);
  return parse(await authFetch(`${API}/sms/parse-image`, { method: "POST", body: form }));
}

export async function analyzeSmsFile(file) {
  const form = new FormData();
  form.append("file", file);
  return parse(await authFetch(`${API}/sms/parse-file`, { method: "POST", body: form }));
}

export async function confirmSmsImport(payload) {
  return parse(
    await authFetch(`${API}/sms/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    })
  );
}

export async function rejectSmsImport(importId, reason = "") {
  return parse(
    await authFetch(`${API}/sms/imports/${encodeURIComponent(importId)}/reject`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason }),
    })
  );
}

export async function updateSmsImport(importId, extracted) {
  return parse(
    await authFetch(`${API}/sms/imports/${encodeURIComponent(importId)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ extracted }),
    })
  );
}

export async function getSmsImports() {
  return parse(await authFetch(`${API}/sms/imports`));
}
