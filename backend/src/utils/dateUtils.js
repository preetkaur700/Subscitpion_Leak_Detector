/**
 * SubSense AI — Global Calendar Date & Timezone-Safe Date Utility
 *
 * Separates calendar-only dates (YYYY-MM-DD, e.g. next_billing_date / MySQL DATE)
 * from true point-in-time timestamps (e.g. email Date header / DATETIME / TIMESTAMP)
 * so calendar dates never shift across timezones (Asia/Kolkata, UTC, America/New_York).
 */

const MONTH_MAP = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

function isLeapYear(year) {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

function daysInMonth(year, month) {
  const days = [31, isLeapYear(year) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return days[month - 1] || 0;
}

function isValidYmd(year, month, day) {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1990 || year > 2100) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > daysInMonth(year, month)) return false;
  return true;
}

function toYmdString(year, month, day) {
  if (!isValidYmd(year, month, day)) return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/**
 * Parses a calendar-only date from various international formats without timezone conversion.
 * Supported:
 * - YYYY-MM-DD / YYYY/MM/DD
 * - ISO timestamps at UTC midnight or arbitrary ISO prefixes (extracts calendar prefix safely)
 * - DD Month YYYY / DD Mon YYYY / DD-Mon-YYYY (e.g. 30 December 2026, 30 Dec 2026)
 * - Month DD, YYYY / Mon DD YYYY (e.g. December 30, 2026, Dec 30 2026)
 * - DD/MM/YYYY, MM/DD/YYYY, DD-MM-YYYY, MM-DD-YYYY
 *
 * @param {string|Date} raw
 * @returns {{ year: number, month: number, day: number, iso: string } | null}
 */
function parseCalendarDate(raw) {
  if (!raw) return null;

  if (raw instanceof Date) {
    if (Number.isNaN(raw.getTime())) return null;
    // Use local components if explicitly constructed locally, or UTC if at midnight UTC
    const y = raw.getFullYear();
    const m = raw.getMonth() + 1;
    const d = raw.getDate();
    const iso = toYmdString(y, m, d);
    return iso ? { year: y, month: m, day: d, iso } : null;
  }

  const str = String(raw)
    .replace(/(\d+)(st|nd|rd|th)\b/gi, "$1")
    .replace(/\s+/g, " ")
    .trim();
  if (!str) return null;

  // 1. YYYY-MM-DD or YYYY/MM/DD (with optional ISO T... suffix)
  const isoMatch = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:$|T|\s)/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    const iso = toYmdString(year, month, day);
    if (iso) return { year, month, day, iso };
  }

  // 2. DD Month YYYY / DD-Mon-YYYY (e.g., "30 December 2026", "30 Dec, 2026", "30-Dec-2026")
  const dmyTextMatch = str.match(/^(\d{1,2})[\s\-,]+([A-Za-z]+)[\s\-,]+(\d{4})\b/);
  if (dmyTextMatch) {
    const day = Number(dmyTextMatch[1]);
    const month = MONTH_MAP[dmyTextMatch[2].toLowerCase()];
    const year = Number(dmyTextMatch[3]);
    if (month) {
      const iso = toYmdString(year, month, day);
      if (iso) return { year, month, day, iso };
    }
  }

  // 3. Month DD, YYYY / Mon-DD-YYYY (e.g., "December 30, 2026", "Dec 30 2026")
  const mdyTextMatch = str.match(/^([A-Za-z]+)[\s\-,]+(\d{1,2})(?:st|nd|rd|th)?[\s,.\-]+(\d{4})\b/);
  if (mdyTextMatch) {
    const month = MONTH_MAP[mdyTextMatch[1].toLowerCase()];
    const day = Number(mdyTextMatch[2]);
    const year = Number(mdyTextMatch[3]);
    if (month) {
      const iso = toYmdString(year, month, day);
      if (iso) return { year, month, day, iso };
    }
  }

  // 4. Numeric DD/MM/YYYY or MM/DD/YYYY (supports / and -)
  const numMatch = str.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})\b/);
  if (numMatch) {
    const first = Number(numMatch[1]);
    const second = Number(numMatch[2]);
    const year = Number(numMatch[3]);

    let day;
    let month;
    if (first > 12 && second <= 12) {
      // Unambiguous DD/MM/YYYY (e.g. 30/12/2026)
      day = first;
      month = second;
    } else if (second > 12 && first <= 12) {
      // Unambiguous MM/DD/YYYY (e.g. 12/30/2026)
      month = first;
      day = second;
    } else {
      // Default international DD/MM/YYYY when both <= 12
      day = first;
      month = second;
    }

    const iso = toYmdString(year, month, day);
    if (iso) return { year, month, day, iso };
  }

  return null;
}

/**
 * Normalizes any calendar-date input to "YYYY-MM-DD" without timezone shifting.
 * If input is a Date object representing UTC midnight (e.g. from legacy MySQL DATE or Date.UTC),
 * optional preferUtc=true reads UTC year/month/day directly.
 *
 * @param {string|Date} input
 * @param {boolean} preferUtc
 * @returns {string|null}
 */
function formatCalendarDate(input, preferUtc = false) {
  if (!input) return null;
  if (input instanceof Date) {
    if (Number.isNaN(input.getTime())) return null;
    const y = preferUtc ? input.getUTCFullYear() : input.getFullYear();
    const m = (preferUtc ? input.getUTCMonth() : input.getMonth()) + 1;
    const d = preferUtc ? input.getUTCDate() : input.getDate();
    return toYmdString(y, m, d);
  }
  const parsed = parseCalendarDate(input);
  return parsed ? parsed.iso : null;
}

/**
 * Parses a payment timestamp for DATETIME storage.
 * - If input already contains a time component or RFC2822 timezone (e.g. Gmail Date header),
 *   preserves the exact instant as a Date.
 * - If input is a calendar-only date (e.g. "30 November 2026" or "2026-11-30"),
 *   anchors it at 12:00:00 UTC so the calendar day stays consistent across UTC-11 to UTC+11.
 *
 * @param {string|Date} raw
 * @returns {Date|null}
 */
function toPaymentTimestamp(raw) {
  if (!raw) return null;
  if (raw instanceof Date) {
    return Number.isNaN(raw.getTime()) ? null : raw;
  }

  const str = String(raw).trim();
  if (!str) return null;

  // Check if string has an explicit time component (HH:MM)
  const hasTime = /\d{1,2}:\d{2}/.test(str);
  if (hasTime) {
    const parsed = new Date(str);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }

  // Otherwise treat as calendar-only date -> anchor at 12:00 UTC
  const cal = parseCalendarDate(str);
  if (cal) {
    return new Date(Date.UTC(cal.year, cal.month - 1, cal.day, 12, 0, 0));
  }

  const fallback = new Date(str);
  return Number.isNaN(fallback.getTime()) ? null : fallback;
}

// Single-date token matcher supporting all international formats
const DATE_VALUE_TOKEN =
  "(?:" +
    "\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}" +
    "|" +
    "\\d{1,2}[\\s\\-,]+(?:january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)[\\s\\-,]+\\d{4}" +
    "|" +
    "(?:january|jan|february|feb|march|mar|april|apr|may|june|jun|july|jul|august|aug|september|sept|sep|october|oct|november|nov|december|dec)[\\s\\-,]+\\d{1,2}(?:st|nd|rd|th)?[\\s,.\\-]+\\d{4}" +
    "|" +
    "\\d{1,2}[/-]\\d{1,2}[/-]\\d{4}" +
  ")";

/**
 * Extracts explicit Renewal Date and Payment Date contextually from email text.
 * Never confuses Payment/Transaction/Invoice/Order Date with Next Renewal Date.
 *
 * @param {string} text
 * @returns {{ renewalDate: string | null, paymentDate: Date | null, paymentDateIso: string | null }}
 */
function extractLabeledDates(text) {
  if (!text || typeof text !== "string") {
    return { renewalDate: null, paymentDate: null, paymentDateIso: null };
  }

  // Rejoin soft-wrapped month/day + year splits across table cells/newlines (e.g. "Dec 05,\n2026")
  const normalizedText = text.replace(/(\b\d{1,2},?)\s*\r?\n\s*(\d{4}\b)/g, "$1 $2");

  // 1. Explicit Renewal / Next Billing Date labels ("Date" optional!)
  const renewalRegex = new RegExp(
    "(?:next\\s+(?:billing|bill|charge|renewal|payment)(?:\\s+date)?|" +
    "upcoming\\s+(?:renewal|billing|payment)(?:\\s+date)?|" +
    "(?:subscription|membership|plan)?\\s*(?:auto[-\\s]?)?renews?\\s+(?:on|date)|" +
    "renewal\\s*(?:date|on)?|" +
    "(?:your\\s+)?next\\s+charge\\s+(?:is\\s+on|date)|" +
    "next\\s+cycle(?:\\s+date)?)" +
    "\\s*(?:[:=\\-]|is|on|\\s)+\\s*(" + DATE_VALUE_TOKEN + ")",
    "i"
  );

  let renewalDate = null;
  const renMatch = normalizedText.match(renewalRegex);
  if (renMatch && renMatch[1]) {
    renewalDate = formatCalendarDate(renMatch[1]);
  }

  // 2. Explicit Transaction / Payment Date labels (explicitly NOT preceded by "next " or "renewal")
  const paymentDateRegex = new RegExp(
    "(?:^|[\\r\\n\\s,;•|])(?!(?:next|upcoming)\\s+)(?:transaction\\s+date|payment\\s+date|date\\s+of\\s+payment|paid\\s+on|charged\\s+on|billing\\s+date|invoice\\s+date|order\\s+date|date)\\s*(?:[:=\\-]|is|on|\\s)+\\s*(" +
    DATE_VALUE_TOKEN +
    ")",
    "i"
  );

  let paymentDate = null;
  let paymentDateIso = null;
  const payMatch = normalizedText.match(paymentDateRegex);
  if (payMatch && payMatch[1]) {
    paymentDateIso = formatCalendarDate(payMatch[1]);
    paymentDate = toPaymentTimestamp(payMatch[1]);
  }

  return { renewalDate, paymentDate, paymentDateIso };
}

/**
 * Pure calendar arithmetic for fallback next billing date computation.
 * Never shifts calendar dates through local-to-UTC conversion.
 *
 * @param {string|Date} baseDateInput
 * @param {string} billingCycle
 * @returns {string|null} YYYY-MM-DD
 */
function computeFallbackNextBillingDate(baseDateInput, billingCycle = "monthly") {
  let y;
  let m;
  let d;

  if (typeof baseDateInput === "string") {
    const cal = parseCalendarDate(baseDateInput);
    if (cal) {
      y = cal.year;
      m = cal.month;
      d = cal.day;
    } else {
      const parsed = new Date(baseDateInput);
      if (Number.isNaN(parsed.getTime())) return null;
      y = parsed.getUTCFullYear();
      m = parsed.getUTCMonth() + 1;
      d = parsed.getUTCDate();
    }
  } else if (baseDateInput instanceof Date && !Number.isNaN(baseDateInput.getTime())) {
    y = baseDateInput.getUTCFullYear();
    m = baseDateInput.getUTCMonth() + 1;
    d = baseDateInput.getUTCDate();
  } else {
    const now = new Date();
    y = now.getUTCFullYear();
    m = now.getUTCMonth() + 1;
    d = now.getUTCDate();
  }

  const cycle = String(billingCycle || "monthly").toLowerCase().trim();

  function addMonths(monthsToAdd) {
    const zeroMonth = (m - 1) + monthsToAdd;
    const targetYear = y + Math.floor(zeroMonth / 12);
    const targetMonth = (((zeroMonth % 12) + 12) % 12) + 1;
    const maxDay = daysInMonth(targetYear, targetMonth);
    return toYmdString(targetYear, targetMonth, Math.min(d, maxDay));
  }

  function addDays(daysToAdd) {
    const dt = new Date(Date.UTC(y, m - 1, d + daysToAdd));
    return toYmdString(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }

  // Handle explicit custom interval like "every 14 days" or "every 2 months"
  const customDaysMatch = cycle.match(/every\s+(\d+)\s+days?/i);
  if (customDaysMatch) return addDays(Number(customDaysMatch[1]));

  const customWeeksMatch = cycle.match(/every\s+(\d+)\s+weeks?/i);
  if (customWeeksMatch) return addDays(Number(customWeeksMatch[1]) * 7);

  const customMonthsMatch = cycle.match(/every\s+(\d+)\s+months?/i);
  if (customMonthsMatch) return addMonths(Number(customMonthsMatch[1]));

  if (cycle.includes("year") || cycle.includes("annual")) {
    return addMonths(12);
  }
  if (cycle.includes("half") || cycle.includes("semi") || cycle.includes("biannual")) {
    return addMonths(6);
  }
  if (cycle.includes("quarter")) {
    return addMonths(3);
  }
  if (cycle.includes("week")) {
    return addDays(7);
  }

  return addMonths(1);
}

module.exports = {
  parseCalendarDate,
  formatCalendarDate,
  toPaymentTimestamp,
  extractLabeledDates,
  computeFallbackNextBillingDate,
  toYmdString,
};
