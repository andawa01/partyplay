import type { Prisma } from "@prisma/client";

import { db } from "../config/db";
import { badRequest, conflict, notFound } from "../lib/api-error";
import { paginationArgs, paginationMeta, type PaginationQuery } from "../lib/pagination";
import { money } from "../lib/money";
import type {
  CreatePackageInput,
  PackageItemsInput,
  UpdatePackageInput,
} from "../schemas/packages";
import type { AuditContext } from "./audit";
import { auditCatalogueChange, packageAuditSnapshot } from "./catalogue-audit";
import { destroyManagedImage } from "./cloudinary";

const packageFields = {
  id: true,
  slug: true,
  name: true,
  description: true,
  imageUrl: true,
  price: true,
  minQuantity: true,
  maxQuantity: true,
  duration: true,
  isFeatured: true,
  items: {
    select: { quantity: true, equipment: { select: { slug: true, name: true } } },
    orderBy: { quantity: "desc" },
  },
} satisfies Prisma.PackageSelect;

type PackageRow = Prisma.PackageGetPayload<{ select: typeof packageFields }>;

function toPublicPackage(row: PackageRow) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    imageUrl: row.imageUrl,
    price: money(row.price),
    minQuantity: row.minQuantity,
    maxQuantity: row.maxQuantity,
    duration: row.duration,
    isFeatured: row.isFeatured,
    items: row.items.map((item) => ({
      quantity: item.quantity,
      equipment: item.equipment,
    })),
  };
}

export async function listPackages(pagination: PaginationQuery) {
  const where = { isActive: true };
  const [rows, total] = await Promise.all([
    db.package.findMany({
      where,
      select: packageFields,
      orderBy: [{ isFeatured: "desc" }, { name: "asc" }],
      ...paginationArgs(pagination),
    }),
    db.package.count({ where }),
  ]);

  return { data: rows.map(toPublicPackage), meta: paginationMeta(total, pagination) };
}

export async function getPackageBySlug(slug: string) {
  const row = await db.package.findFirst({
    where: { slug, isActive: true },
    select: packageFields,
  });

  if (!row) {
    throw notFound(`Package "${slug}" was not found`);
  }

  return toPublicPackage(row);
}

// ---------------------------------------------------------------------------
// Admin management (F4).
// ---------------------------------------------------------------------------

const adminPackageFields = {
  ...packageFields,
  imagePublicId: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  items: {
    select: {
      equipmentId: true,
      quantity: true,
      equipment: { select: { slug: true, name: true } },
    },
    orderBy: { quantity: "desc" },
  },
} satisfies Prisma.PackageSelect;

type AdminPackageRow = Prisma.PackageGetPayload<{ select: typeof adminPackageFields }>;

function toAdminPackage(row: AdminPackageRow) {
  return {
    ...toPublicPackage(row),
    imagePublicId: row.imagePublicId,
    items: row.items.map((item) => ({
      equipmentId: item.equipmentId,
      quantity: item.quantity,
      equipment: item.equipment,
    })),
    isActive: row.isActive,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function listAdminPackages(pagination: PaginationQuery) {
  const [rows, total] = await Promise.all([
    db.package.findMany({
      select: adminPackageFields,
      orderBy: [{ isActive: "desc" }, { name: "asc" }],
      ...paginationArgs(pagination),
    }),
    db.package.count(),
  ]);

  return { data: rows.map(toAdminPackage), meta: paginationMeta(total, pagination) };
}

export async function getAdminPackageById(id: string) {
  const row = await db.package.findUnique({ where: { id }, select: adminPackageFields });
  if (!row) {
    throw notFound(`Package "${id}" was not found`);
  }
  return toAdminPackage(row);
}

export async function createPackage(
  input: CreatePackageInput,
  adminId: string,
  auditContext: AuditContext = {},
) {
  const created = await db.package.create({ data: input, select: { id: true } });
  const result = await getAdminPackageById(created.id);

  await auditCatalogueChange({
    actorId: adminId,
    action: "catalogue.package.created",
    entityType: "Package",
    entityId: created.id,
    before: null,
    after: await packageAuditSnapshot(created.id),
    context: auditContext,
  });

  return result;
}

export async function updatePackageById(
  id: string,
  input: UpdatePackageInput,
  adminId: string,
  auditContext: AuditContext = {},
) {
  const existing = await assertPackageExists(id);
  const before = await packageAuditSnapshot(id);
  await db.package.update({ where: { id }, data: input });

  if (
    input.imagePublicId !== undefined &&
    existing.imagePublicId &&
    existing.imagePublicId !== input.imagePublicId
  ) {
    await destroyManagedImage(existing.imagePublicId);
  }

  const result = await getAdminPackageById(id);

  await auditCatalogueChange({
    actorId: adminId,
    action: "catalogue.package.updated",
    entityType: "Package",
    entityId: id,
    before,
    after: await packageAuditSnapshot(id),
    context: auditContext,
  });

  return result;
}

/** A package that appears on a booking is deactivated instead of deleted. */
export async function deletePackageById(
  id: string,
  adminId: string,
  auditContext: AuditContext = {},
): Promise<void> {
  const existing = await assertPackageExists(id);

  const bookingCount = await db.packageBooking.count({ where: { packageId: id } });
  if (bookingCount > 0) {
    throw conflict(
      `This package is used by ${bookingCount} booking(s). Deactivate it instead of deleting.`,
      { bookingCount },
    );
  }

  const before = await packageAuditSnapshot(id);
  await db.package.delete({ where: { id } });

  await auditCatalogueChange({
    actorId: adminId,
    action: "catalogue.package.deleted",
    entityType: "Package",
    entityId: id,
    before,
    after: null,
    context: auditContext,
  });

  await destroyManagedImage(existing.imagePublicId);
}

/** Replaces the whole item set atomically, so a failure never leaves a half package. */
export async function replacePackageItems(
  id: string,
  input: PackageItemsInput,
  adminId: string,
  auditContext: AuditContext = {},
) {
  await assertPackageExists(id);
  const before = await packageAuditSnapshot(id);

  if (input.items.length > 0) {
    const equipmentIds = input.items.map((item) => item.equipmentId);
    const found = await db.equipment.findMany({
      where: { id: { in: equipmentIds } },
      select: { id: true },
    });
    const foundIds = new Set(found.map((row) => row.id));
    const missingEquipmentIds = equipmentIds.filter((equipmentId) => !foundIds.has(equipmentId));

    if (missingEquipmentIds.length > 0) {
      throw badRequest("Some equipment items do not exist", { missingEquipmentIds });
    }
  }

  await db.$transaction(async (tx) => {
    await tx.packageItem.deleteMany({ where: { packageId: id } });
    if (input.items.length > 0) {
      await tx.packageItem.createMany({
        data: input.items.map((item) => ({
          packageId: id,
          equipmentId: item.equipmentId,
          quantity: item.quantity,
        })),
      });
    }
  });

  const result = await getAdminPackageById(id);

  await auditCatalogueChange({
    actorId: adminId,
    action: "catalogue.package.items.updated",
    entityType: "Package",
    entityId: id,
    before,
    after: await packageAuditSnapshot(id),
    context: auditContext,
  });

  return result;
}

async function assertPackageExists(
  id: string,
): Promise<{ id: string; imagePublicId: string | null }> {
  const found = await db.package.findUnique({
    where: { id },
    select: { id: true, imagePublicId: true },
  });
  if (!found) {
    throw notFound(`Package "${id}" was not found`);
  }
  return found;
}
