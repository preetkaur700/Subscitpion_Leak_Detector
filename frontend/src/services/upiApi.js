import API_URL from "../config/api";
import { authFetch } from "./apiClient";
import { parseUpiApiResponse, selectUpiProviders } from "./upiApiContract";

async function request(path, options = {}) {
  const response = await authFetch(`${API_URL}/upi${path}`, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  return parseUpiApiResponse(response);
}

export const getUpiProviders = () => request("/providers");
export const getUpiConnectionStatus = (providerId) => request(`/connections/${encodeURIComponent(providerId)}`);

export async function getSelectedUpiStatuses(selectedSources = []) {
  const discovery = await getUpiProviders();
  const selectedProviders = selectUpiProviders(selectedSources, discovery.providers || []);
  return Promise.all(selectedProviders.map(async (provider) => {
    try {
      const connection = await getUpiConnectionStatus(provider.id);
      return { provider, connection, error: null };
    } catch (error) {
      return { provider, connection: null, error };
    }
  }));
}

export const initiateUpiConnection = (providerId) => request(`/connections/${encodeURIComponent(providerId)}`, { method: "POST" });
export const syncUpiHistory = (providerId) => request(`/connections/${encodeURIComponent(providerId)}/historical-sync`, { method: "POST" });
export const syncUpiIncremental = (providerId) => request(`/connections/${encodeURIComponent(providerId)}/sync`, { method: "POST" });
export const revokeUpiConnection = (providerId) => request(`/connections/${encodeURIComponent(providerId)}`, { method: "DELETE" });
