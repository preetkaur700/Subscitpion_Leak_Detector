import API from "../config/api";
import { authFetch } from "./apiClient";

function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isPushSupported() {
  return typeof window !== "undefined" && "serviceWorker" in navigator && "PushManager" in window;
}

export function getBrowserPermission() {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  return Notification.permission; // "default", "granted", or "denied"
}

export async function registerServiceWorker() {
  if (!isPushSupported()) return null;
  try {
    const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
    return registration;
  } catch (err) {
    console.error("[pushService] Service worker registration failed:", err);
    return null;
  }
}

export async function getVapidPublicKey() {
  const res = await authFetch(`${API}/notifications/vapid-public-key`);
  if (!res.ok) throw new Error("Failed to fetch VAPID public key");
  const data = await res.json();
  return data.publicKey;
}

export async function getPushPreference() {
  const response = await authFetch(`${API}/notifications/push-preferences`);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Failed to load browser notification preference.");
  return Boolean(data.enabled);
}

export async function setPushPreference(enabled) {
  const response = await authFetch(`${API}/notifications/push-preferences`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: Boolean(enabled) }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Failed to save browser notification preference.");
  return Boolean(data.enabled);
}

export async function checkPushSubscription() {
  if (!isPushSupported()) return { supported: false, subscribed: false };
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();
  return {
    supported: true,
    permission: Notification.permission,
    subscribed: Boolean(subscription),
    subscription,
  };
}

export async function subscribeToPush() {
  if (!isPushSupported()) {
    throw new Error("Push notifications are not supported in this browser.");
  }

  // Request browser permission only upon user invocation
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    throw new Error(
      permission === "denied"
        ? "Notification permission was blocked in browser settings."
        : "Notification permission was dismissed."
    );
  }

  const publicKey = await getVapidPublicKey();
  if (!publicKey) {
    throw new Error("Server VAPID public key is not configured.");
  }

  const registration = await navigator.serviceWorker.ready;
  let subscription = await registration.pushManager.getSubscription();

  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(publicKey),
    });
  }

  // Register subscription on backend
  const res = await authFetch(`${API}/notifications/push-subscription`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ subscription: subscription.toJSON() }),
  });

  if (!res.ok) {
    throw new Error("Failed to register subscription with SubSense server.");
  }

  try {
    await setPushPreference(true);
  } catch (error) {
    try {
      await authFetch(`${API}/notifications/push-subscription`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ endpoint: subscription.endpoint }),
      });
      await subscription.unsubscribe();
    } catch {}
    throw error;
  }

  return { success: true, subscription };
}

export async function unsubscribeFromPush() {
  if (!isPushSupported()) return { success: true };

  await setPushPreference(false);
  const registration = await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription();

  if (subscription) {
    const endpoint = subscription.endpoint;
    const response = await authFetch(`${API}/notifications/push-subscription`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint }),
    });
    if (!response.ok) throw new Error("Browser notifications are disabled, but this device could not be removed from the server.");
    await subscription.unsubscribe();
  }

  return { success: true };
}

export async function sendTestPush() {
  const res = await authFetch(`${API}/notifications/test-push`, {
    method: "POST",
  });
  if (!res.ok) throw new Error("Failed to dispatch test notification");
  return res.json();
}
