import type { Prisma } from "@prisma/client";

import { db } from "../config/db";
import { badRequest } from "../lib/api-error";

type DiscountClient = Prisma.TransactionClient | typeof db;

export type OfferResolution = {
  offerId: string;
  /** Promo code for a typed offer, or the offer slug as the redemption label for automatic. */
  code: string;
  discountAmount: number;
  maxRedemptions: number | null;
  isAutomatic: boolean;
};

const offerSelect = {
  id: true,
  slug: true,
  code: true,
  isActive: true,
  startsAt: true,
  endsAt: true,
  discountType: true,
  discountValue: true,
  appliesTo: true,
  appliesToId: true,
  maxRedemptions: true,
} satisfies Prisma.OfferSelect;

type OfferRow = Prisma.OfferGetPayload<{ select: typeof offerSelect }>;

function applies(
  offer: Pick<OfferRow, "appliesTo" | "appliesToId">,
  equipmentIds: string[],
  packageIds: string[],
): boolean {
  switch (offer.appliesTo) {
    case "ALL_BOOKINGS":
      return true;
    case "ALL_EQUIPMENT":
      return equipmentIds.length > 0;
    case "ALL_PACKAGES":
      return packageIds.length > 0;
    case "ONE_EQUIPMENT":
      return offer.appliesToId !== null && equipmentIds.includes(offer.appliesToId);
    case "ONE_PACKAGE":
      return offer.appliesToId !== null && packageIds.includes(offer.appliesToId);
  }
}

function inWindow(offer: Pick<OfferRow, "startsAt" | "endsAt">, now: Date): boolean {
  if (offer.startsAt && offer.startsAt.getTime() > now.getTime()) {
    return false;
  }
  if (offer.endsAt && offer.endsAt.getTime() < now.getTime()) {
    return false;
  }
  return true;
}

function discountFor(
  offer: Pick<OfferRow, "discountType" | "discountValue">,
  subtotal: number,
): number {
  const value = Number(offer.discountValue);
  const raw = offer.discountType === "PERCENTAGE" ? (subtotal * value) / 100 : value;
  return Math.min(subtotal, Math.max(0, Math.round(raw * 100) / 100));
}

/**
 * Resolves a promo code against the catalogue the caller already validated (P3-05).
 * Unknown, inactive, out-of-window and inapplicable codes all fail with a 400 so the
 * customer can correct the code before the booking transaction writes anything.
 */
export async function resolveOffer(
  input: {
    code: string;
    equipmentIds: string[];
    packageIds: string[];
    subtotal: number;
  },
  client: DiscountClient = db,
): Promise<OfferResolution> {
  const code = input.code.trim().toUpperCase();
  const offer = await client.offer.findUnique({
    where: { code },
    select: offerSelect,
  });

  if (!offer || !offer.code) {
    throw badRequest("That promo code is not valid", { code });
  }
  if (!offer.isActive) {
    throw badRequest("That promo code is no longer active", { code });
  }

  const now = new Date();
  if (offer.startsAt && offer.startsAt.getTime() > now.getTime()) {
    throw badRequest("That promo code is not active yet", { code });
  }
  if (offer.endsAt && offer.endsAt.getTime() < now.getTime()) {
    throw badRequest("That promo code has expired", { code });
  }
  if (!applies(offer, input.equipmentIds, input.packageIds)) {
    throw badRequest("That promo code does not apply to this booking", { code });
  }

  return {
    offerId: offer.id,
    code: offer.code,
    discountAmount: discountFor(offer, input.subtotal),
    maxRedemptions: offer.maxRedemptions,
    isAutomatic: false,
  };
}

/**
 * Picks the best eligible no-code offer for the cart. It is used when the customer did
 * not type a code, so a published "save KES X" offer is not merely decoration. The best
 * discount wins; the earliest end date breaks ties, then the slug keeps it deterministic.
 *
 * `customerId` is supplied during creation, where per-customer caps can be checked. The
 * public quote has no customer, so it only filters offers whose global cap is exhausted.
 */
export async function resolveAutomaticOffer(
  input: {
    equipmentIds: string[];
    packageIds: string[];
    subtotal: number;
  },
  client: DiscountClient = db,
  customerId?: string,
): Promise<OfferResolution | null> {
  const now = new Date();
  const offers = await client.offer.findMany({
    where: { isActive: true, code: null },
    select: offerSelect,
  });

  const candidates = offers
    .filter((offer) => inWindow(offer, now) && applies(offer, input.equipmentIds, input.packageIds))
    .map((offer) => ({ offer, discountAmount: discountFor(offer, input.subtotal) }))
    .filter((candidate) => candidate.discountAmount > 0)
    .sort((a, b) => {
      if (b.discountAmount !== a.discountAmount) {
        return b.discountAmount - a.discountAmount;
      }
      const aEnd = a.offer.endsAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
      const bEnd = b.offer.endsAt?.getTime() ?? Number.MAX_SAFE_INTEGER;
      return aEnd - bEnd || a.offer.slug.localeCompare(b.offer.slug);
    });

  if (candidates.length === 0) {
    return null;
  }

  const offerIds = candidates.map((candidate) => candidate.offer.id);
  const [counts, customerRedemptions] = await Promise.all([
    client.offerRedemption.groupBy({
      by: ["offerId"],
      where: { offerId: { in: offerIds } },
      _count: { _all: true },
    }),
    customerId
      ? client.offerRedemption.findMany({
          where: { customerId, offerId: { in: offerIds } },
          select: { offerId: true },
        })
      : Promise.resolve([]),
  ]);

  const usedByOffer = new Map(counts.map((row) => [row.offerId, row._count._all]));
  const usedByCustomer = new Set(customerRedemptions.map((row) => row.offerId));

  for (const candidate of candidates) {
    const used = usedByOffer.get(candidate.offer.id) ?? 0;
    if (candidate.offer.maxRedemptions !== null && used >= candidate.offer.maxRedemptions) {
      continue;
    }
    if (usedByCustomer.has(candidate.offer.id)) {
      continue;
    }

    return {
      offerId: candidate.offer.id,
      code: candidate.offer.code ?? candidate.offer.slug,
      discountAmount: candidate.discountAmount,
      maxRedemptions: candidate.offer.maxRedemptions,
      isAutomatic: true,
    };
  }

  return null;
}
