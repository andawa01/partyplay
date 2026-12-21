import type { Request, Response } from "express";

import { authConfig, sessionCookieMaxAgeMs, sessionCookieOptions } from "../config/auth";
import { unauthorized } from "../lib/api-error";
import { signSessionToken } from "../lib/tokens";
import { clearCsrfToken, rotateCsrfToken } from "../middleware/csrf";
import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  resetPasswordSchema,
} from "../schemas/auth";
import { recordAudit } from "../services/audit";
import * as auth from "../services/auth";

function auditContext(req: Request) {
  return { ip: req.ip, userAgent: req.get("user-agent") };
}

export async function login(req: Request, res: Response): Promise<void> {
  const input = loginSchema.parse(req.body);
  const { admin, token } = await auth.login(input, auditContext(req));

  res.cookie(authConfig.cookieName, token, {
    ...sessionCookieOptions,
    maxAge: sessionCookieMaxAgeMs,
  });
  rotateCsrfToken(res);
  res.json({ data: admin });
}

export async function forgotPassword(req: Request, res: Response): Promise<void> {
  const input = forgotPasswordSchema.parse(req.body);
  await auth.requestPasswordReset(input.email);

  res.status(202).json({
    data: {
      message: "If that email belongs to an admin, a reset link is on its way.",
    },
  });
}

export async function logout(req: Request, res: Response): Promise<void> {
  await recordAudit(
    { actorType: "ADMIN", actorId: req.admin?.id ?? null, action: "auth.logout" },
    auditContext(req),
  );
  res.clearCookie(authConfig.cookieName, sessionCookieOptions);
  clearCsrfToken(res);
  res.status(204).send();
}

export async function me(req: Request, res: Response): Promise<void> {
  const admin = req.admin;
  if (!admin) {
    throw unauthorized("Authentication required");
  }
  res.json({ data: admin });
}

export async function changePassword(req: Request, res: Response): Promise<void> {
  const admin = req.admin;
  if (!admin) {
    throw unauthorized("Authentication required");
  }

  const input = changePasswordSchema.parse(req.body);
  const { sessionVersion } = await auth.changePassword(admin.id, input, auditContext(req));

  // Every older cookie is now invalid. Replace this browser's session so the operator
  // who made the change is not signed out of the device they are using.
  res.cookie(authConfig.cookieName, signSessionToken(admin.id, sessionVersion), {
    ...sessionCookieOptions,
    maxAge: sessionCookieMaxAgeMs,
  });
  rotateCsrfToken(res);
  res.status(204).send();
}

export async function resetPassword(req: Request, res: Response): Promise<void> {
  const input = resetPasswordSchema.parse(req.body);
  await auth.resetPassword(input, auditContext(req));

  // The reset increments the session version; drop any cookie that happens to be
  // present in this browser as well.
  res.clearCookie(authConfig.cookieName, sessionCookieOptions);
  clearCsrfToken(res);
  res.status(204).send();
}
