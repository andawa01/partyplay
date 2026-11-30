import type { Prisma } from "@prisma/client";

import { db } from "../config/db";
import { badRequest } from "../lib/api-error";

type DiscountClient = Prisma.TransactionClient | typeof db;

export type OfferResolution = {
  offerId: string;
  code: string;
  discountAmount: number;
  maxRedemptions: number | null;
};

function applies(
  offer: {
    appliesTo: "ALL_BOOKINGS" | "ALL_EQUIPMENT" | "ALL_PACKAGES" | "ONE_EQUIPMENT" | "ONE_PACKAGE";
    appliesToId: string | null;
  },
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
    select: {
      id: true,
      code: true,
      isActive: true,
      startsAt: true,
      endsAt: true,
      discountType: true,
      discountValue: true,
      appliesTo: true,
      appliesToId: true,
      maxRedemptions: true,
    },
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

  const value = Number(offer.discountValue);
  const raw = offer.discountType === "PERCENTAGE" ? (input.subtotal * value) / 100 : value;
  const discountAmount = Math.min(input.subtotal, Math.max(0, Math.round(raw * 100) / 100));

  return {
    offerId: offer.id,
    code: offer.code,
    discountAmount,
    maxRedemptions: offer.maxRedemptions,
  };
}
