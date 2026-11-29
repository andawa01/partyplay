/**
 * Opaque key for one user submission. The server stores the first response and replays it
 * for retries with the same key, so a double-click or a network timeout cannot create two
 * bookings or two payments.
 */
export function newIdempotencyKey(): string {
  const cryptoApi = globalThis.crypto;

  if (cryptoApi && typeof cryptoApi.randomUUID === "function") {
    return cryptoApi.randomUUID();
  }

  if (cryptoApi && typeof cryptoApi.getRandomValues === "function") {
    const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  return `pp-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 14)}`;
}
