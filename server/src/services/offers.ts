import type { DiscountType, OfferAppliesTo, Prisma } from "@prisma/client";

import { db } from "../config/db";
import { badRequest, notFound } from "../lib/api-error";
import { paginationArgs, paginationMeta, type PaginationQuery } from "../lib/pagination";
import { money } from "../lib/money";
import type { CreateOfferInput, UpdateOfferInput } from "../schemas/offers";
import type { AuditContext } from "./audit";
import { auditCatalogueChange, offerAuditSnapshot } from "./catalogue-audit";

const offerFields = {
  id: true,
  slug: true,
  name: true,
  description: true,
  discountType: true,
  discountValue: true,
  appliesTo: true,
  appliesToId: true,
  code: true,
  startsAt: true,
  endsAt: true,
  isActive: true,
  maxRedemptions: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.OfferSelect;

type OfferRow = Prisma.OfferGetPayload<{ select: typeof offerFields }>;

function toPublicOffer(row: OfferRow) {
  const { isActive: _isActive, createdAt: _createdAt, updatedAt: _updatedAt, ...rest } = row;
  return { ...rest, discountValue: money(row.discountValue) };
}

function toAdminOffer(row: OfferRow) {
  return { ...row, discountValue: money(row.discountValue) };
}

/**
 * The public list is the active offers inside their date window. Code-based offers are
 * redeemed on the booking form; no-code offers are automatically applied when the
 * customer does not supply a promo code, subject to cap and redemption limits. A null
 * bound means "no limit".
 */
export async function listOffers(pagination: PaginationQuery) {
  const now = new Date();
  const where = {
    isActive: true,
    AND: [
      { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
      { OR: [{ endsAt: null }, { endsAt: { gte: now } }] },
    ],
  } satisfies Prisma.OfferWhereInput;

  const [offers, total] = await Promise.all([
    db.offer.findMany({
      where,
      select: offerFields,
      orderBy: { createdAt: "desc" },
      ...paginationArgs(pagination),
    }),
    db.offer.count({ where }),
  ]);

  return { data: offers.map(toPublicOffer), meta: paginationMeta(total, pagination) };
}

// ---------------------------------------------------------------------------
// Admin management (F4). The percentage cap and the single-item target can only
// be judged against the effective values of a partial update, so they live here
// rather than in the schema.
// ---------------------------------------------------------------------------

function assertOfferRules(offer: {
  discountType: DiscountType;
  discountValue: Prisma.Decimal | string;
  appliesTo: OfferAppliesTo;
  appliesToId: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
}): void {
  const value = Number(offer.discountValue);

  if (!Number.isFinite(value) || value <= 0) {
    throw badRequest("discountValue must be greater than 0", { field: "discountValue" });
  }

  if (offer.discountType === "PERCENTAGE" && value > 100) {
    throw badRequest("A percentage discount cannot exceed 100", { field: "discountValue" });
  }

  if (
    (offer.appliesTo === "ONE_EQUIPMENT" || offer.appliesTo === "ONE_PACKAGE") &&
    !offer.appliesToId
  ) {
    throw badRequest(
      `appliesToId is required when the offer applies to ${offer.appliesTo === "ONE_EQUIPMENT" ? "one equipment item" : "one package"}`,
      { field: "appliesToId" },
    );
  }

  if (offer.startsAt && offer.endsAt && offer.endsAt.getTime() < offer.startsAt.getTime()) {
    throw badRequest("endsAt must be on or after startsAt", { field: "endsAt" });
  }
}

export async function listAdminOffers(pagination: PaginationQuery) {
  const [offers, total] = await Promise.all([
    db.offer.findMany({
      select: offerFields,
      orderBy: { createdAt: "desc" },
      ...paginationArgs(pagination),
    }),
    db.offer.count(),
  ]);

  const counts = await db.offerRedemption.groupBy({
    by: ["offerId"],
    where: { offerId: { in: offers.map((offer) => offer.id) } },
    _count: { _all: true },
  });
  const used = new Map(counts.map((row) => [row.offerId, row._count._all]));

  return {
    data: offers.map((offer) => ({
      ...toAdminOffer(offer),
      redemptionCount: used.get(offer.id) ?? 0,
    })),
    meta: paginationMeta(total, pagination),
  };
}

export async function getAdminOfferById(id: string) {
  const offer = await db.offer.findUnique({ where: { id }, select: offerFields });
  if (!offer) {
    throw notFound(`Offer "${id}" was not found`);
  }
  return toAdminOffer(offer);
}

export async function createOffer(
  input: CreateOfferInput,
  adminId: string,
  auditContext: AuditContext = {},
) {
  assertOfferRules({
    ...input,
    appliesToId: input.appliesToId ?? null,
    startsAt: input.startsAt ?? null,
    endsAt: input.endsAt ?? null,
  });

  const created = await db.offer.create({ data: input, select: { id: true } });
  const result = await getAdminOfferById(created.id);

  await auditCatalogueChange({
    actorId: adminId,
    action: "catalogue.offer.created",
    entityType: "Offer",
    entityId: created.id,
    before: null,
    after: await offerAuditSnapshot(created.id),
    context: auditContext,
  });

  return result;
}

export async function updateOfferById(
  id: string,
  input: UpdateOfferInput,
  adminId: string,
  auditContext: AuditContext = {},
) {
  const existing = await db.offer.findUnique({ where: { id }, select: offerFields });
  if (!existing) {
    throw notFound(`Offer "${id}" was not found`);
  }
  const before = await offerAuditSnapshot(id);

  assertOfferRules({
    discountType: input.discountType ?? existing.discountType,
    discountValue: input.discountValue ?? existing.discountValue,
    appliesTo: input.appliesTo ?? existing.appliesTo,
    appliesToId: input.appliesToId !== undefined ? input.appliesToId : existing.appliesToId,
    startsAt: input.startsAt !== undefined ? input.startsAt : existing.startsAt,
    endsAt: input.endsAt !== undefined ? input.endsAt : existing.endsAt,
  });

  await db.offer.update({ where: { id }, data: input });
  const result = await getAdminOfferById(id);

  await auditCatalogueChange({
    actorId: adminId,
    action: "catalogue.offer.updated",
    entityType: "Offer",
    entityId: id,
    before,
    after: await offerAuditSnapshot(id),
    context: auditContext,
  });

  return result;
}

export async function deleteOfferById(
  id: string,
  adminId: string,
  auditContext: AuditContext = {},
): Promise<void> {
  const existing = await db.offer.findUnique({ where: { id }, select: { id: true } });
  if (!existing) {
    throw notFound(`Offer "${id}" was not found`);
  }

  const before = await offerAuditSnapshot(id);
  await db.offer.delete({ where: { id } });

  await auditCatalogueChange({
    actorId: adminId,
    action: "catalogue.offer.deleted",
    entityType: "Offer",
    entityId: id,
    before,
    after: null,
    context: auditContext,
  });
}
