/**
 * SubSense AI — Frontend Timezone-Safe Calendar Date Utilities
 *
 * Calendar-only dates (e.g. next_billing_date = "2026-12-30") represent pure dates
 * rather than UTC timestamps. Formatting them with local timezone causes UTC-midnight
 * values to shift backward in negative-offset timezones (e.g. America/New_York).
 * These helpers preserve exact calendar dates in every browser timezone.
 */

export function extractCalendarYmd(value) {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, "0");
    const d = String(value.getDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  const str = String(value).trim();
  const match = str.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|T|\s)/);
  if (match) {
    return `${match[1]}-${match[2]}-${match[3]}`;
  }
  return null;
}

export function parseCalendarToUtcDate(value) {
  const ymd = extractCalendarYmd(value);
  if (!ymd) {
    const fallback = new Date(value);
    return Number.isNaN(fallback.getTime()) ? null : fallback;
  }
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d));
}

export function formatCalendarDate(
  value,
  locale = "en-IN",
  options = { day: "2-digit", month: "short", year: "numeric" },
  fallback = "Not detected"
) {
  if (!value) return fallback;
  const ymd = extractCalendarYmd(value);
  if (ymd) {
    const [y, m, d] = ymd.split("-").map(Number);
    const utcDate = new Date(Date.UTC(y, m - 1, d));
    return new Intl.DateTimeFormat(locale, { ...options, timeZone: "UTC" }).format(utcDate);
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return fallback;
  return new Intl.DateTimeFormat(locale, options).format(parsed);
}

export function daysUntilCalendarDate(value) {
  if (!value) return null;
  const ymd = extractCalendarYmd(value);
  const now = new Date();
  const todayUtc = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());

  if (ymd) {
    const [y, m, d] = ymd.split("-").map(Number);
    const targetUtc = Date.UTC(y, m - 1, d);
    return Math.round((targetUtc - todayUtc) / 86400000);
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  const targetUtc = Date.UTC(parsed.getFullYear(), parsed.getMonth(), parsed.getDate());
  return Math.round((targetUtc - todayUtc) / 86400000);
}

export function todayLocalYmd(monthsToAdd = 0) {
  const d = new Date();
  if (monthsToAdd) {
    d.setMonth(d.getMonth() + monthsToAdd);
  }
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
