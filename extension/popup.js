const tokenEl = document.querySelector("#token");
const apiEl = document.querySelector("#api");
const statusEl = document.querySelector("#status");
const controls = document.querySelector("#controls");
const connectButton = document.querySelector("#connect");
const pauseButton = document.querySelector("#pause");
const disconnectButton = document.querySelector("#disconnect");
async function post(path) {
  const { token, apiBase } = await chrome.storage.local.get(["token", "apiBase"]);
  const response = await fetch(`${apiBase}/usage/${path}`, { method: "POST", headers: { Authorization: `Bearer ${token}` } });
  if (!response.ok) throw new Error("Could not update tracker. Reconnect from the SubSense Analytics page.");
  return response.json();
}
async function render() {
  const saved = await chrome.storage.local.get(["token", "apiBase", "services", "paused"]);
  apiEl.value = saved.apiBase || apiEl.value;
  const connected = Boolean(saved.token);
  tokenEl.hidden = connected;
  apiEl.hidden = connected;
  connectButton.hidden = connected;
  controls.hidden = !connected;
  pauseButton.textContent = saved.paused ? "Resume tracking" : "Pause tracking";
  statusEl.textContent = !connected ? "Not connected" : saved.paused ? "Tracking paused" : `Tracking active · ${saved.services?.length || 0} supported services`;
}
connectButton.addEventListener("click", async () => {
  const token = tokenEl.value.trim();
  const apiBase = apiEl.value.trim().replace(/\/$/, "");
  if (!token || !/^https?:\/\//.test(apiBase)) { statusEl.textContent = "Enter a valid token and API URL."; return; }
  connectButton.disabled = true;
  try {
    const apiUrl = new URL(apiBase);
    if (apiUrl.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(apiUrl.hostname)) throw new Error("Use HTTPS for the API URL outside local development.");
    if (apiUrl.protocol === "https:" && !await chrome.permissions.request({ origins: [`${apiUrl.origin}/*`] })) throw new Error("Allow access to your SubSense API host to connect the tracker.");
    const response = await fetch(`${apiBase}/usage/status`, { headers: { Authorization: `Bearer ${token}` } });
    if (!response.ok) throw new Error("Token rejected. Generate a new token from the signed-in SubSense Analytics page.");
    const servicesResponse = await fetch(`${apiBase}/usage/extension-services`, { headers: { Authorization: `Bearer ${token}` } });
    const payload = await servicesResponse.json();
    if (!servicesResponse.ok) throw new Error(payload.error || "Unable to load supported services.");
    await chrome.storage.local.set({ token, apiBase, services: payload.services || [], paused: false });
    await render();
  } catch (error) { statusEl.textContent = error.message; }
  finally { connectButton.disabled = false; }
});
pauseButton.addEventListener("click", async () => {
  try {
    const saved = await chrome.storage.local.get(["paused", "token", "apiBase"]);
    await post(saved.paused ? "resume" : "pause");
    if (saved.paused) {
      const response = await fetch(`${saved.apiBase}/usage/extension-services`, { headers: { Authorization: `Bearer ${saved.token}` } });
      if (response.ok) { const result = await response.json(); await chrome.storage.local.set({ services: result.services || [], servicesRefreshedAt: Date.now() }); }
    }
    await chrome.storage.local.set({ paused: !saved.paused, activeUsageSince: {} });
    await render();
  }
  catch (error) { statusEl.textContent = error.message; }
});
disconnectButton.addEventListener("click", async () => {
  try {
    const saved = await chrome.storage.local.get(["token", "apiBase"]);
    await fetch(`${saved.apiBase}/usage/disconnect`, { method: "DELETE", headers: { Authorization: `Bearer ${saved.token}` } });
    await chrome.storage.local.clear(); await render();
  } catch (error) { statusEl.textContent = error.message; }
});
render();
