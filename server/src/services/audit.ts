import type { Prisma } from "@prisma/client";

import { db } from "../config/db";

export type AuditContext = {
  ip?: string | null;
  userAgent?: string | null;
};

export type AuditEvent = {
  actorType?: "ADMIN" | "CUSTOMER" | "SYSTEM";
  actorId?: string | null;
  action: string;
  entityType?: string;
  entityId?: string | null;
  metadata?: Record<string, unknown>;
};

/**
 * Security and money events must never be lost because the audit write itself failed,
 * but they also must not turn a successful login into a 500. Log and carry on; the
 * request logger keeps the error visible to an operator.
 */
export async function recordAudit(event: AuditEvent, context: AuditContext = {}): Promise<void> {
  try {
    await db.auditLog.create({
      data: {
        actorType: event.actorType ?? "SYSTEM",
        actorId: event.actorId ?? null,
        action: event.action,
        entityType: event.entityType ?? null,
        entityId: event.entityId ?? null,
        ip: context.ip ?? null,
        userAgent: context.userAgent ?? null,
        metadata: (event.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
      },
    });
  } catch (error) {
    console.error(`Could not write audit event ${event.action}`, error);
  }
}
