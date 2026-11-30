import { db } from "../config/db";
import { formatCalendarDate } from "../lib/dates";
import { money } from "../lib/money";
import { recordAudit, type AuditContext } from "./audit";

/**
 * Catalogue and settings changes are rare, high-impact and often irreversible for a
 * booking already in progress. Snapshots intentionally keep prices, availability and
 * package contents only; image handles and unrelated internals stay out of the audit.
 */
export async function equipmentAuditSnapshot(id: string) {
  const row = await db.equipment.findUnique({
    where: { id },
    select: {
      id: true,
      slug: true,
      name: true,
      categoryId: true,
      pricingMode: true,
      pricePerDay: true,
      pricePerWeek: true,
      flatPrice: true,
      minQuantity: true,
      maxQuantity: true,
      isActive: true,
      inventory: { select: { total: true } },
    },
  });

  if (!row) {
    return null;
  }

  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    categoryId: row.categoryId,
    pricingMode: row.pricingMode,
    pricePerDay: money(row.pricePerDay),
    pricePerWeek: money(row.pricePerWeek),
    flatPrice: money(row.flatPrice),
    minQuantity: row.minQuantity,
    maxQuantity: row.maxQuantity,
    isActive: row.isActive,
    inventoryTotal: row.inventory[0]?.total ?? 0,
  };
}

export async function packageAuditSnapshot(id: string) {
  const row = await db.package.findUnique({
    where: { id },
    select: {
      id: true,
      slug: true,
      name: true,
      price: true,
      minQuantity: true,
      maxQuantity: true,
      duration: true,
      isFeatured: true,
      isActive: true,
      items: {
        select: {
          equipmentId: true,
          quantity: true,
          equipment: { select: { name: true } },
        },
        orderBy: { equipmentId: "asc" },
      },
    },
  });

  if (!row) {
    return null;
  }

  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    price: money(row.price),
    minQuantity: row.minQuantity,
    maxQuantity: row.maxQuantity,
    duration: row.duration,
    isFeatured: row.isFeatured,
    isActive: row.isActive,
    items: row.items.map((item) => ({
      equipmentId: item.equipmentId,
      equipmentName: item.equipment.name,
      quantity: item.quantity,
    })),
  };
}

export async function offerAuditSnapshot(id: string) {
  const row = await db.offer.findUnique({
    where: { id },
    select: {
      id: true,
      slug: true,
      name: true,
      discountType: true,
      discountValue: true,
      appliesTo: true,
      appliesToId: true,
      code: true,
      startsAt: true,
      endsAt: true,
      isActive: true,
    },
  });

  if (!row) {
    return null;
  }

  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    discountType: row.discountType,
    discountValue: money(row.discountValue),
    appliesTo: row.appliesTo,
    appliesToId: row.appliesToId,
    code: row.code,
    startsAt: row.startsAt?.toISOString() ?? null,
    endsAt: row.endsAt?.toISOString() ?? null,
    isActive: row.isActive,
  };
}

export function blackoutAuditSnapshot(row: {
  id: string;
  equipmentId: string;
  startDate: Date;
  endDate: Date;
  reason: string;
  equipment?: { name: string; slug: string };
}) {
  return {
    id: row.id,
    equipmentId: row.equipmentId,
    equipmentName: row.equipment?.name ?? null,
    equipmentSlug: row.equipment?.slug ?? null,
    startDate: formatCalendarDate(row.startDate),
    endDate: formatCalendarDate(row.endDate),
    reason: row.reason,
  };
}

export function settingsAuditSnapshot(row: {
  id: string;
  businessName: string;
  contactPhone: string | null;
  contactWhatsApp: string | null;
  contactEmail: string | null;
  address: string | null;
  aboutText: string | null;
  facebookUrl: string | null;
  instagramUrl: string | null;
  tiktokUrl: string | null;
  xUrl: string | null;
  defaultDurationDays: number;
  holdMinutes: number;
  minNoticeHours: number;
  sameDayCutoffHour: number | null;
  currency: string;
  updatedAt: Date;
}) {
  return {
    id: row.id,
    businessName: row.businessName,
    contactPhone: row.contactPhone,
    contactWhatsApp: row.contactWhatsApp,
    contactEmail: row.contactEmail,
    address: row.address,
    aboutText: row.aboutText,
    facebookUrl: row.facebookUrl,
    instagramUrl: row.instagramUrl,
    tiktokUrl: row.tiktokUrl,
    xUrl: row.xUrl,
    defaultDurationDays: row.defaultDurationDays,
    holdMinutes: row.holdMinutes,
    minNoticeHours: row.minNoticeHours,
    sameDayCutoffHour: row.sameDayCutoffHour,
    currency: row.currency,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function auditCatalogueChange(input: {
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  before: unknown;
  after: unknown;
  context?: AuditContext;
}): Promise<void> {
  await recordAudit(
    {
      actorType: "ADMIN",
      actorId: input.actorId,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      metadata: {
        before: input.before ?? null,
        after: input.after ?? null,
      } as Record<string, unknown>,
    },
    input.context,
  );
}
