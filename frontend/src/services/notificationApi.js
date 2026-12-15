import API from "../config/api";
import { authFetch } from "./apiClient";

/**
 * Fetches notifications and unread counter for current user.
 */
export async function getNotifications({ limit = 50, unreadOnly = false } = {}) {
  const params = new URLSearchParams();
  if (limit) params.set("limit", limit);
  if (unreadOnly) params.set("unread_only", "true");
  const selectedAccount = localStorage.getItem("subsense-selected-account");
  if (selectedAccount) params.set("account", selectedAccount);

  const response = await authFetch(`${API}/notifications?${params.toString()}`);

  if (!response.ok) {
    throw new Error("Unable to fetch notifications");
  }

  return response.json();
}

/**
 * Marks an individual notification as read.
 */
export async function markNotificationRead(id) {
  const response = await authFetch(`${API}/notifications/${id}/read`, {
    method: "PATCH",
  });

  if (!response.ok) {
    throw new Error("Unable to mark notification as read");
  }

  return response.json();
}

/**
 * Marks all notifications as read for current user.
 */
export async function markAllNotificationsRead() {
  const response = await authFetch(`${API}/notifications/read-all`, {
    method: "PATCH",
  });

  if (!response.ok) {
    throw new Error("Unable to mark all notifications as read");
  }

  return response.json();
}

/**
 * Deletes an individual notification.
 */
export async function deleteNotificationApi(id) {
  const response = await authFetch(`${API}/notifications/${id}`, {
    method: "DELETE",
  });

  if (!response.ok) {
    throw new Error("Unable to delete notification");
  }

  return response.json();
}
