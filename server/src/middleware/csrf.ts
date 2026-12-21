import { randomBytes, timingSafeEqual } from "node:crypto";

import type { NextFunction, Request, Response } from "express";

import {
  CSRF_COOKIE_NAME,
  CSRF_HEADER_NAME,
  SESSION_COOKIE_NAME,
  csrfCookieOptions,
  sessionCookieMaxAgeMs,
} from "../config/auth";
import { ApiError } from "../lib/api-error";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function readCookie(req: Request, name: string): string | null {
  const cookies: unknown = req.cookies;
  if (!cookies || typeof cookies !== "object") {
    return null;
  }
  const value = (cookies as Record<string, unknown>)[name];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function tokensMatch(expected: string, supplied: string): boolean {
  const expectedBuffer = Buffer.from(expected);
  const suppliedBuffer = Buffer.from(supplied);
  if (expectedBuffer.length !== suppliedBuffer.length) {
    return false;
  }
  return timingSafeEqual(expectedBuffer, suppliedBuffer);
}

/** Issue a fresh double-submit token; called on login so a session starts with one. */
export function rotateCsrfToken(res: Response): string {
  const token = randomBytes(32).toString("base64url");
  res.cookie(CSRF_COOKIE_NAME, token, {
    ...csrfCookieOptions,
    maxAge: sessionCookieMaxAgeMs,
  });
  return token;
}

export function clearCsrfToken(res: Response): void {
  res.clearCookie(CSRF_COOKIE_NAME, csrfCookieOptions);
}

/**
 * Issues a token on safe requests when one is missing. This covers a browser that has a
 * session from before CSRF was introduced, and lets the SPA call GET endpoints before
 * login without a special bootstrap route.
 */
export function csrfProtection(req: Request, res: Response, next: NextFunction): void {
  const cookieToken = readCookie(req, CSRF_COOKIE_NAME);

  if (SAFE_METHODS.has(req.method)) {
    if (!cookieToken) {
      rotateCsrfToken(res);
    }
    next();
    return;
  }

  const hasSession = readCookie(req, SESSION_COOKIE_NAME) !== null;

  // Public writes (booking requests, quotes) have no session to protect, and login /
  // password-reset cannot carry a token before a session exists. Only requests that
  // actually present the session cookie need to prove they read the token.
  if (!hasSession) {
    next();
    return;
  }

  const supplied = req.get(CSRF_HEADER_NAME);
  if (!cookieToken || !supplied || !tokensMatch(cookieToken, supplied)) {
    next(
      new ApiError(
        403,
        "CSRF_INVALID",
        "Your session could not be verified. Refresh and try again.",
      ),
    );
    return;
  }

  next();
}
