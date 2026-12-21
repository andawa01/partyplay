import type { Request } from "express";

import type { AuditContext } from "../services/audit";
import { unauthorized } from "./api-error";

/** Every admin router has `requireAdmin`, so a missing id is a programming error. */
export function adminIdFromRequest(req: Request): string {
  const id = req.admin?.id;
  if (!id) {
    throw unauthorized("Authentication required");
  }
  return id;
}

export function auditContextFromRequest(req: Request): AuditContext {
  return { ip: req.ip, userAgent: req.get("user-agent") };
}
