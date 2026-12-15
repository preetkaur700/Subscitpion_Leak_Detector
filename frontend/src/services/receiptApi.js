// frontend/src/services/receiptApi.js
import API_URL from "../config/api";
import { authFetch } from "./apiClient";

/**
 * Uploads a receipt file (PDF, JPG, JPEG, PNG) to the backend for extraction.
 *
 * @param {File} file
 * @returns {Promise<{ success: boolean, receipt_id: number, extracted: object, is_duplicate: boolean, duplicate_details?: object, method: string, confidence: number }>}
 */
export async function uploadReceipt(file) {
  if (!file) {
    throw new Error("Please select a file to upload.");
  }

  // Client-side validation: format and size
  const allowedTypes = [
    "application/pdf",
    "image/jpeg",
    "image/jpg",
    "image/png",
    "image/webp",
  ];
  if (!allowedTypes.includes(file.type.toLowerCase())) {
    throw new Error("Unsupported file type. Please upload a PDF, JPG, JPEG, or PNG document.");
  }

  const maxBytes = 5 * 1024 * 1024; // 5 MB
  if (file.size > maxBytes) {
    throw new Error(`File is too large (${(file.size / (1024 * 1024)).toFixed(1)}MB). Maximum allowed size is 5MB.`);
  }

  const formData = new FormData();
  formData.append("receipt", file);

  const response = await authFetch(`${API_URL}/receipts/upload`, {
    method: "POST",
    body: formData,
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || "Failed to process receipt upload.");
  }

  return data;
}

/**
 * Saves reviewed receipt information as a subscription, a payment record, or both.
 *
 * @param {number|string} receiptId
 * @param {object} payload
 * @returns {Promise<{ success: boolean, message: string, subscription_id?: number, payment_id?: number }>}
 */
export async function saveReceipt(receiptId, payload) {
  if (!receiptId) {
    throw new Error("Receipt ID is required to save.");
  }

  const response = await authFetch(`${API_URL}/receipts/${receiptId}/save`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || "Failed to save receipt record.");
  }

  return data;
}

/**
 * Fetches user's list of uploaded receipts.
 */
export async function getReceipts() {
  const response = await authFetch(`${API_URL}/receipts`);
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || "Failed to load receipts.");
  }
  return data.receipts || [];
}

/**
 * Fetches single receipt details.
 */
export async function getReceipt(receiptId) {
  const response = await authFetch(`${API_URL}/receipts/${receiptId}`);
  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || "Failed to load receipt details.");
  }
  return data.receipt;
}

/**
 * Returns the authenticated preview URL for the receipt document.
 */
export function getReceiptFileUrl(receiptId) {
  return `${API_URL}/receipts/${receiptId}/file`;
}

