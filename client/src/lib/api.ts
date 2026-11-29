/**
 * The single HTTP entry point for the client. Every feature calls `apiFetch` instead of
 * `fetch` so the envelope, error shape and credentials handling stay in one place.
 */

export interface ApiMeta {
  total: number;
  page: number;
  pageSize: number;
}

export interface ApiResult<T, M = ApiMeta> {
  data: T;
  meta?: M;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const CSRF_COOKIE = "pp_csrf";
const CSRF_HEADER = "X-CSRF-Token";
const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/** Double-submit token: the server matches this header against the pp_csrf cookie. */
function readCookie(name: string): string | null {
  if (typeof document === "undefined") {
    return null;
  }
  const prefix = `${name}=`;
  const entry = document.cookie.split("; ").find((cookie) => cookie.startsWith(prefix));
  return entry ? decodeURIComponent(entry.slice(prefix.length)) : null;
}

async function parseBody(response: Response): Promise<unknown> {
  if (response.status === 204) {
    return null;
  }
  const text = await response.text();
  if (text === "") {
    return null;
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export async function apiFetch<T, M = ApiMeta>(
  path: string,
  init?: RequestInit,
): Promise<ApiResult<T, M>> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (UNSAFE_METHODS.has((init?.method ?? "GET").toUpperCase()) && !headers.has(CSRF_HEADER)) {
    const token = readCookie(CSRF_COOKIE);
    if (token) {
      headers.set(CSRF_HEADER, token);
    }
  }

  const response = await fetch(path, {
    ...init,
    headers,
    credentials: init?.credentials ?? "include",
  });

  const body = await parseBody(response);

  if (!response.ok) {
    let code = `HTTP_${response.status}`;
    let message = response.statusText || "Request failed";
    let details: unknown;
    if (isRecord(body)) {
      if (typeof body.code === "string") {
        code = body.code;
      }
      if (typeof body.error === "string") {
        message = body.error;
      }
      if ("details" in body) {
        details = body.details;
      }
    } else if (typeof body === "string" && body !== "") {
      message = body;
    }
    throw new ApiError(response.status, code, message, details);
  }

  if (body === null) {
    return { data: undefined as T };
  }

  if (isRecord(body) && "data" in body) {
    const meta = isRecord(body.meta) ? (body.meta as unknown as M) : undefined;
    return { data: body.data as T, meta };
  }

  // Endpoints that return a bare value are passed through unchanged.
  return { data: body as T };
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}
