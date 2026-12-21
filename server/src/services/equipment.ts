import type { Prisma } from "@prisma/client";

import { db } from "../config/db";
import { badRequest, notFound } from "../lib/api-error";
import { parseCalendarDate } from "../lib/dates";
import { money } from "../lib/money";
import type { EquipmentListQuery } from "../schemas/catalogue";
import type { CreateEquipmentInput, UpdateEquipmentInput } from "../schemas/equipment";
import type { AuditContext } from "./audit";
import { getAvailability } from "./availability";
import { auditCatalogueChange, equipmentAuditSnapshot } from "./catalogue-audit";
import { destroyManagedImage } from "./cloudinary";
import { expireOverdueBookings } from "./hold-expiry";

/**
 * `imagePublicId` is deliberately absent: it is a Cloudinary handle for deletion, not
 * something the public site needs. Prices are Decimal columns and are formatted below.
 */
const equipmentSummaryFields = {
  id: true,
  slug: true,
  name: true,
  description: true,
  imageUrl: true,
  note: true,
  pricePerDay: true,
  pricePerWeek: true,
  flatPrice: true,
  pricingMode: true,
  minQuantity: true,
  maxQuantity: true,
  category: { select: { slug: true, name: true } },
  inventory: { select: { total: true } },
} satisfies Prisma.EquipmentSelect;

const equipmentDetailFields = {
  ...equipmentSummaryFields,
  category: { select: { slug: true, name: true, parent: { select: { slug: true, name: true } } } },
} satisfies Prisma.EquipmentSelect;

type EquipmentRow = Prisma.EquipmentGetPayload<{ select: typeof equipmentSummaryFields }>;
type EquipmentDetailRow = Prisma.EquipmentGetPayload<{ select: typeof equipmentDetailFields }>;

function toSummary(row: EquipmentRow) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    imageUrl: row.imageUrl,
    note: row.note,
    pricePerDay: money(row.pricePerDay),
    pricePerWeek: money(row.pricePerWeek),
    flatPrice: money(row.flatPrice),
    pricingMode: row.pricingMode,
    minQuantity: row.minQuantity,
    maxQuantity: row.maxQuantity,
    total: row.inventory[0]?.total ?? 0,
    category: row.category,
  };
}

export async function listEquipment(query: EquipmentListQuery) {
  const where: Prisma.EquipmentWhereInput = { isActive: true };

  if (query.category) {
    where.categoryId = { in: await categoryIdsForSlug(query.category) };
  }

  if (query.q) {
    where.OR = [
      { name: { contains: query.q, mode: "insensitive" } },
      { description: { contains: query.q, mode: "insensitive" } },
    ];
  }

  const [total, rows] = await db.$transaction([
    db.equipment.count({ where }),
    db.equipment.findMany({
      where,
      select: equipmentSummaryFields,
      orderBy: { name: "asc" },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
  ]);

  const availability = await availabilityForQuery(
    query,
    rows.map((row) => row.id),
  );

  return {
    data: rows.map((row) => ({
      ...toSummary(row),
      ...(availability ? { available: availability.get(row.id) ?? 0 } : {}),
    })),
    meta: {
      total,
      page: query.page,
      pageSize: query.pageSize,
      totalPages: Math.ceil(total / query.pageSize),
    },
  };
}

export async function getEquipmentBySlug(slug: string) {
  const row: EquipmentDetailRow | null = await db.equipment.findFirst({
    where: { slug, isActive: true },
    select: equipmentDetailFields,
  });

  if (!row) {
    throw notFound(`Equipment "${slug}" was not found`);
  }

  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    imageUrl: row.imageUrl,
    note: row.note,
    pricePerDay: money(row.pricePerDay),
    pricePerWeek: money(row.pricePerWeek),
    flatPrice: money(row.flatPrice),
    pricingMode: row.pricingMode,
    minQuantity: row.minQuantity,
    maxQuantity: row.maxQuantity,
    total: row.inventory[0]?.total ?? 0,
    category: row.category,
  };
}

/** A group category filters by itself and its children, so its page is never empty. */
async function categoryIdsForSlug(slug: string): Promise<string[]> {
  const category = await db.category.findUnique({
    where: { slug },
    select: { id: true, children: { select: { id: true } } },
  });

  if (!category) {
    throw notFound(`Category "${slug}" was not found`);
  }

  return [category.id, ...category.children.map((child) => child.id)];
}

/** Returns availability keyed by equipment id, or null when no dates were supplied. */
async function availabilityForQuery(
  query: EquipmentListQuery,
  equipmentIds: string[],
): Promise<Map<string, number> | null> {
  if (query.startDate === undefined || query.endDate === undefined) {
    return null;
  }

  const startDate = parseCalendarDate(query.startDate);
  const endDate = parseCalendarDate(query.endDate);
  if (startDate.getTime() > endDate.getTime()) {
    throw badRequest("endDate must be on or after startDate");
  }

  await expireOverdueBookings({ equipmentIds });

  const rows = await getAvailability({ equipmentIds, startDate, endDate });
  return new Map(rows.map((row) => [row.equipmentId, row.available]));
}

// ---------------------------------------------------------------------------
// Admin management (F4). Admins see inactive rows and write; the public
// functions above stay active-only and read-only.
// ---------------------------------------------------------------------------

const adminEquipmentFields = {
  ...equipmentDetailFields,
  imagePublicId: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.EquipmentSelect;

type AdminEquipmentRow = Prisma.EquipmentGetPayload<{ select: typeof adminEquipmentFields }>;

function toAdminEquipment(row: AdminEquipmentRow) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    imageUrl: row.imageUrl,
    imagePublicId: row.imagePublicId,
    note: row.note,
    pricePerDay: money(row.pricePerDay),
    pricePerWeek: money(row.pricePerWeek),
    flatPrice: money(row.flatPrice),
    pricingMode: row.pricingMode,
    minQuantity: row.minQuantity,
    maxQuantity: row.maxQuantity,
    total: row.inventory[0]?.total ?? 0,
    category: row.category,
    isActive: row.isActive,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function listAdminEquipment(query: EquipmentListQuery) {
  const where: Prisma.EquipmentWhereInput = {};

  if (query.category) {
    where.categoryId = { in: await categoryIdsForSlug(query.category) };
  }

  if (query.q) {
    where.OR = [
      { name: { contains: query.q, mode: "insensitive" } },
      { description: { contains: query.q, mode: "insensitive" } },
    ];
  }

  const [total, rows] = await db.$transaction([
    db.equipment.count({ where }),
    db.equipment.findMany({
      where,
      select: adminEquipmentFields,
      orderBy: { name: "asc" },
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
  ]);

  return {
    data: rows.map(toAdminEquipment),
    meta: {
      total,
      page: query.page,
      pageSize: query.pageSize,
      totalPages: Math.ceil(total / query.pageSize),
    },
  };
}

export async function getAdminEquipmentById(id: string) {
  const row = await db.equipment.findUnique({ where: { id }, select: adminEquipmentFields });
  if (!row) {
    throw notFound(`Equipment "${id}" was not found`);
  }
  return toAdminEquipment(row);
}

export async function createEquipment(
  input: CreateEquipmentInput,
  adminId: string,
  auditContext: AuditContext = {},
) {
  await assertCategoryExists(input.categoryId);

  const created = await db.equipment.create({ data: input, select: { id: true } });
  const result = await getAdminEquipmentById(created.id);

  await auditCatalogueChange({
    actorId: adminId,
    action: "catalogue.equipment.created",
    entityType: "Equipment",
    entityId: created.id,
    before: null,
    after: await equipmentAuditSnapshot(created.id),
    context: auditContext,
  });

  return result;
}

export async function updateEquipmentById(
  id: string,
  input: UpdateEquipmentInput,
  adminId: string,
  auditContext: AuditContext = {},
) {
  const existing = await assertEquipmentExists(id);
  const before = await equipmentAuditSnapshot(id);

  if (input.categoryId) {
    await assertCategoryExists(input.categoryId);
  }

  await db.equipment.update({ where: { id }, data: input });

  // Only delete the previous asset when the caller explicitly supplied a new image
  // reference. A PATCH that omits the field leaves the existing image alone.
  if (
    input.imagePublicId !== undefined &&
    existing.imagePublicId &&
    existing.imagePublicId !== input.imagePublicId
  ) {
    await destroyManagedImage(existing.imagePublicId);
  }

  const result = await getAdminEquipmentById(id);

  await auditCatalogueChange({
    actorId: adminId,
    action: "catalogue.equipment.updated",
    entityType: "Equipment",
    entityId: id,
    before,
    after: await equipmentAuditSnapshot(id),
    context: auditContext,
  });

  return result;
}

/** Deactivation is the delete: bookings keep their rows, the public list stops showing it. */
export async function deactivateEquipmentById(
  id: string,
  adminId: string,
  auditContext: AuditContext = {},
): Promise<void> {
  await assertEquipmentExists(id);
  const before = await equipmentAuditSnapshot(id);
  await db.equipment.update({ where: { id }, data: { isActive: false } });

  await auditCatalogueChange({
    actorId: adminId,
    action: "catalogue.equipment.deactivated",
    entityType: "Equipment",
    entityId: id,
    before,
    after: await equipmentAuditSnapshot(id),
    context: auditContext,
  });
}

export async function setInventoryTotal(
  id: string,
  total: number,
  adminId: string,
  auditContext: AuditContext = {},
) {
  await assertEquipmentExists(id);
  const before = await equipmentAuditSnapshot(id);

  const result = await db.equipmentInventory.upsert({
    where: { equipmentId: id },
    update: { total },
    create: { equipmentId: id, total },
    select: { equipmentId: true, total: true },
  });

  await auditCatalogueChange({
    actorId: adminId,
    action: "catalogue.equipment.inventory.updated",
    entityType: "Equipment",
    entityId: id,
    before,
    after: await equipmentAuditSnapshot(id),
    context: auditContext,
  });

  return result;
}

async function assertEquipmentExists(
  id: string,
): Promise<{ id: string; imagePublicId: string | null }> {
  const equipment = await db.equipment.findUnique({
    where: { id },
    select: { id: true, imagePublicId: true },
  });
  if (!equipment) {
    throw notFound(`Equipment "${id}" was not found`);
  }
  return equipment;
}

async function assertCategoryExists(categoryId: string): Promise<void> {
  const category = await db.category.findUnique({
    where: { id: categoryId },
    select: { id: true },
  });
  if (!category) {
    throw notFound(`Category "${categoryId}" was not found`);
  }
}
