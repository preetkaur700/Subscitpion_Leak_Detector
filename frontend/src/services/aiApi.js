import API from "../config/api";
import { authFetch } from "./apiClient";

/**
 * Send natural-language question to SubSense AI backend
 * @param {string} question
 * @returns {Promise<{ success: boolean, question: string, answer: string, provider: string, note?: string, dataSummary: object }>}
 */
export async function askAIQuestion(question, options = {}) {
  const params = new URLSearchParams();
  if (options.account) params.set("account", options.account);
  const query = params.toString();
  const response = await authFetch(`${API}/ai/ask${query ? `?${query}` : ""}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ question }),
  });

  const data = await response.json();
  if (!response.ok) {
    throw new Error(data.error || "SubSense AI was unable to answer right now.");
  }

  return data;
}
