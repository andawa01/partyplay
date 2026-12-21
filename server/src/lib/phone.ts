/**
 * Kenyan numbers arrive in four common forms: 0712345678, 0112345678,
 * +254712345678 and 254712345678. Store the local 10-digit form so existing rows and
 * admin search keep working; an M-Pesa adapter can add the 254 prefix when it needs an
 * MSISDN.
 */
const LOCAL_PATTERN = /^0\d{9}$/;
const INTERNATIONAL_PATTERN = /^254\d{9}$/;

export function normalizeKenyanPhone(value: string): string | null {
  // Spaces, hyphens and brackets are presentation, not part of the number.
  const compact = value.trim().replace(/[\s()-]/g, "");
  const digits = compact.startsWith("+") ? compact.slice(1) : compact;

  if (LOCAL_PATTERN.test(digits)) {
    return digits;
  }
  if (INTERNATIONAL_PATTERN.test(digits)) {
    return `0${digits.slice(3)}`;
  }

  return null;
}
