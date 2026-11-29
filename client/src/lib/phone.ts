/**
 * Mirrors the server's Kenyan phone rule: accept the forms a customer types, store the
 * local 10-digit form. Keeping this in one module stops the booking form and the admin
 * transport form from drifting apart.
 */
const LOCAL_PATTERN = /^0\d{9}$/;
const INTERNATIONAL_PATTERN = /^254\d{9}$/;

export const KENYAN_PHONE_ERROR = "Enter a Kenyan phone number as 07…, 01… or +254…";

export function normalizeKenyanPhone(value: string): string | null {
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
