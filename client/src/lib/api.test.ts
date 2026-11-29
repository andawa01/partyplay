import { afterEach, describe, expect, it, vi } from "vitest";

import { apiFetch } from "./api";

function jsonResponse(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("apiFetch CSRF recovery", () => {
  afterEach(() => {
    document.cookie = "pp_csrf=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
    vi.unstubAllGlobals();
  });

  it("signals a revoked session on admin 401s", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(jsonResponse({ code: "UNAUTHORIZED" }, 401)));
    const handler = vi.fn();
    window.addEventListener("partyplay:unauthorized", handler);

    await expect(apiFetch("/api/admin/bookings", { method: "GET" })).rejects.toMatchObject({
      status: 401,
    });
    expect(handler).toHaveBeenCalledTimes(1);

    window.removeEventListener("partyplay:unauthorized", handler);
  });

  it("bootstraps a token and retries once after CSRF_INVALID", async () => {
    document.cookie = "pp_csrf=fresh-token; path=/";
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ code: "CSRF_INVALID" }, 403))
      .mockResolvedValueOnce(jsonResponse({ code: "UNAUTHORIZED" }, 401))
      .mockResolvedValueOnce(jsonResponse({ data: { ok: true } }, 200));
    vi.stubGlobal("fetch", fetchMock);

    const result = await apiFetch<{ ok: boolean }>("/api/admin/example", {
      method: "POST",
      body: JSON.stringify({ value: 1 }),
    });

    expect(result.data).toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/api/auth/me");
    const retryHeaders = fetchMock.mock.calls[2]?.[1]?.headers as Headers;
    expect(retryHeaders.get("X-CSRF-Token")).toBe("fresh-token");
  });
});
