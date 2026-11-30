import type { Prisma } from "@prisma/client";

import { db } from "../config/db";
import { badRequest, conflict, notFound } from "../lib/api-error";
import { formatCalendarDate, parseCalendarDate } from "../lib/dates";
import type { CreateClosureInput } from "../schemas/closures";
import type { AuditContext } from "./audit";
import { auditCatalogueChange } from "./catalogue-audit";

type ClosureClient = Prisma.TransactionClient | typeof db;

const closureFields = {
  id: true,
  startDate: true,
  endDate: true,
  reason: true,
  createdAt: true,
} satisfies Prisma.BusinessClosureSelect;

type ClosureRow = Prisma.BusinessClosureGetPayload<{ select: typeof closureFields }>;

export function serializeClosure(row: ClosureRow) {
  return {
    id: row.id,
    startDate: formatCalendarDate(row.startDate),
    endDate: formatCalendarDate(row.endDate),
    reason: row.reason,
    createdAt: row.createdAt.toISOString(),
  };
}

function closureSnapshot(row: ClosureRow) {
  return {
    id: row.id,
    startDate: formatCalendarDate(row.startDate),
    endDate: formatCalendarDate(row.endDate),
    reason: row.reason,
  };
}

export async function listClosures() {
  const rows = await db.businessClosure.findMany({
    select: closureFields,
    orderBy: { startDate: "asc" },
  });
  return rows.map(serializeClosure);
}

/** Closures that overlap an inclusive booking range. */
export async function getClosuresForRange(
  startDate: Date,
  endDate: Date,
  client: ClosureClient = db,
): Promise<ClosureRow[]> {
  return client.businessClosure.findMany({
    where: { startDate: { lte: endDate }, endDate: { gte: startDate } },
    select: closureFields,
    orderBy: { startDate: "asc" },
  });
}

export async function findClosureOverlap(
  startDate: Date,
  endDate: Date,
  client: ClosureClient = db,
): Promise<ClosureRow | null> {
  return client.businessClosure.findFirst({
    where: { startDate: { lte: endDate }, endDate: { gte: startDate } },
    select: closureFields,
  });
}

/** A single message the quote, creation and confirmation paths can share. */
export function closureMessage(closure: ClosureRow): string {
  const start = formatCalendarDate(closure.startDate);
  const end = formatCalendarDate(closure.endDate);
  const dates = start === end ? start : `${start} to ${end}`;
  return `The business is closed on ${dates} (${closure.reason}). Please pick different dates.`;
}

export async function createClosure(
  input: CreateClosureInput,
  adminId: string,
  auditContext: AuditContext = {},
) {
  const startDate = parseCalendarDate(input.startDate);
  const endDate = parseCalendarDate(input.endDate);

  if (endDate.getTime() < startDate.getTime()) {
    throw badRequest("endDate must be on or after startDate", {
      startDate: input.startDate,
      endDate: input.endDate,
    });
  }

  const overlap = await findClosureOverlap(startDate, endDate);
  if (overlap) {
    throw conflict("That date range overlaps an existing closure", {
      closure: serializeClosure(overlap),
    });
  }

  const created = await db.businessClosure.create({
    data: { startDate, endDate, reason: input.reason },
    select: closureFields,
  });

  await auditCatalogueChange({
    actorId: adminId,
    action: "catalogue.closure.created",
    entityType: "BusinessClosure",
    entityId: created.id,
    before: null,
    after: closureSnapshot(created),
    context: auditContext,
  });

  return serializeClosure(created);
}

export async function deleteClosure(
  id: string,
  adminId: string,
  auditContext: AuditContext = {},
): Promise<void> {
  const existing = await db.businessClosure.findUnique({
    where: { id },
    select: closureFields,
  });
  if (!existing) {
    throw notFound(`Closure "${id}" was not found`);
  }

  await db.businessClosure.delete({ where: { id } });

  await auditCatalogueChange({
    actorId: adminId,
    action: "catalogue.closure.deleted",
    entityType: "BusinessClosure",
    entityId: id,
    before: closureSnapshot(existing),
    after: null,
    context: auditContext,
  });
}
