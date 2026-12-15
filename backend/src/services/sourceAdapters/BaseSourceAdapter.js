/**
 * Base Source Adapter Interface
 *
 * All subscription ingestion sources (Gmail, Manual, Google Play, Apple App Store, Bank, UPI)
 * must implement this contract to produce a strictly normalized subscription record.
 */

class BaseSourceAdapter {
  /**
   * Return canonical source identifier (e.g. 'gmail', 'manual', 'google_play', 'apple_app_store')
   * @returns {string}
   */
  getSourceName() {
    throw new Error("getSourceName() must be implemented by adapter subclass.");
  }

  /**
   * Check if this source integration is configured and available.
   * @returns {boolean}
   */
  isAvailable() {
    return false;
  }

  /**
   * Normalizes raw source input into a unified subscription object.
   *
   * Expected output format:
   * {
   *   service_name: string,
   *   normalized_merchant: string,
   *   amount: number,
   *   currency: string,
   *   billing_cycle: string,
   *   next_billing_date: string|null (YYYY-MM-DD),
   *   payment_date: Date|null,
   *   payment_type: 'subscription' | 'payment',
   *   status: string,
   *   source: string,
   *   source_id: string,
   *   confidence: number,
   *   category: string,
   *   metadata: object
   * }
   *
   * @param {object} rawData
   * @param {object} context
   * @returns {object} Normalized subscription record
   */
  normalize(rawData, context = {}) {
    throw new Error("normalize() must be implemented by adapter subclass.");
  }

  /**
   * Validates whether raw data satisfies minimum required fields.
   * @param {object} rawData
   * @returns {boolean}
   */
  validate(rawData) {
    if (!rawData) return false;
    const amount = Number(rawData.amount);
    return !isNaN(amount) && amount > 0;
  }
}

module.exports = BaseSourceAdapter;
