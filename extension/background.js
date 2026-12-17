const API_DEFAULT = "http://localhost:5000/api";
const MINUTE_ALARM = "subsense-active-minute";

async function getConfig() { return chrome.storage.local.get(["token", "apiBase", "services", "paused", "lastUsageEventAt", "activeUsageSince"]); }
async function resetActiveUsage() { await chrome.storage.local.set({ activeUsageSince: {} }); }
function matchService(url, services = []) {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return services.find((item) => host === item.domain || host.endsWith(`.${item.domain}`)) || null;
  } catch { return null; }
}
async function postEvent(config, service) {
  if (!config.token || config.paused || !service) return;
  const serviceKey = String(service.id);
  const now = Date.now();
  const lastSentAt = Number(config.lastUsageEventAt?.[serviceKey]) || 0;
  if (Date.now() - lastSentAt < 55_000) return;
  const activeUsageSince = { ...(config.activeUsageSince || {}) };
  const activeSince = Number(activeUsageSince[serviceKey]);
  if (!activeSince) {
    activeUsageSince[serviceKey] = now;
    await chrome.storage.local.set({ activeUsageSince });
    return;
  }
  if (now - activeSince < 55_000) return;
  activeUsageSince[serviceKey] = now;
  const lastUsageEventAt = { ...(config.lastUsageEventAt || {}), [serviceKey]: now };
  // Persist the minute bucket before sending so overlapping alarm ticks cannot count it twice.
  await chrome.storage.local.set({ lastUsageEventAt, activeUsageSince });
  const event = { subscription_id: service.id, provider: service.provider, domain: service.domain, active_minutes: 1, event_id: crypto.randomUUID() };
  try {
    const response = await fetch(`${config.apiBase || API_DEFAULT}/usage/events`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${config.token}` }, body: JSON.stringify(event) });
    if (response.status === 401 || response.status === 403) await chrome.storage.local.clear();
  } catch { /* Retry is intentionally not queued: never replay time after a browser was inactive. */ }
}
let tickInProgress = false;
async function tick() {
  if (tickInProgress) return;
  tickInProgress = true;
  try {
    await runTick();
  } catch (error) {
    console.warn("SubSense usage tick failed.", error);
  } finally {
    tickInProgress = false;
  }
}
async function runTick() {
  const config = await getConfig();
  if (!config.token || config.paused) return;
  const browserWindow = await chrome.windows.getLastFocused();
  if (!browserWindow?.focused) { await chrome.storage.local.set({ activeUsageSince: {} }); return; }
  const idleState = await chrome.idle.queryState(60);
  if (idleState !== "active") { await chrome.storage.local.set({ activeUsageSince: {} }); return; }
  try {
    const heartbeat = await fetch(`${config.apiBase || API_DEFAULT}/usage/heartbeat`, { method: "POST", headers: { Authorization: `Bearer ${config.token}` } });
    if (heartbeat.status === 401 || heartbeat.status === 403) { await chrome.storage.local.clear(); return; }
  } catch { /* A missed heartbeat is never counted as observed tracker coverage. */ }
  const lastRefresh = Number((await chrome.storage.local.get("servicesRefreshedAt")).servicesRefreshedAt) || 0;
  if (Date.now() - lastRefresh > 24 * 60 * 60 * 1000) {
    try {
      const response = await fetch(`${config.apiBase || API_DEFAULT}/usage/extension-services`, { headers: { Authorization: `Bearer ${config.token}` } });
      if (response.ok) {
        const result = await response.json();
        await chrome.storage.local.set({ services: result.services || [], servicesRefreshedAt: Date.now() });
      }
    } catch { /* Keep existing service mappings and retry on the next active interval. */ }
  }
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  const service = matchService(tabs[0]?.url, config.services || []);
  if (service) {
    const activeUsageSince = config.activeUsageSince || {};
    const currentKey = String(service.id);
    const retained = Object.fromEntries(Object.entries(activeUsageSince).filter(([key]) => key === currentKey));
    if (Object.keys(retained).length !== Object.keys(activeUsageSince).length) await chrome.storage.local.set({ activeUsageSince: retained });
  } else if (Object.keys(config.activeUsageSince || {}).length) {
    await chrome.storage.local.set({ activeUsageSince: {} });
  }
  await postEvent(config, service);
}
chrome.runtime.onInstalled.addListener(async () => {
  await resetActiveUsage();
  chrome.alarms.create(MINUTE_ALARM, { periodInMinutes: 1 });
});
chrome.runtime.onStartup.addListener(async () => {
  await resetActiveUsage();
  chrome.alarms.create(MINUTE_ALARM, { periodInMinutes: 1 });
});
chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === MINUTE_ALARM) tick(); });
chrome.tabs.onActivated.addListener(() => resetActiveUsage());
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (tab.active && (changeInfo.url || changeInfo.status === "complete")) resetActiveUsage();
});
chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId === chrome.windows.WINDOW_ID_NONE) resetActiveUsage();
  else resetActiveUsage();
});
chrome.idle.onStateChanged.addListener((state) => {
  if (state !== "active") resetActiveUsage();
  else resetActiveUsage();
});
