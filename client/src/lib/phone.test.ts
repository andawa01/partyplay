import { describe, expect, it } from "vitest";

import { transportProviderFormSchema } from "./admin-catalogue";
import { bookingDetailsSchema } from "./bookings";
import { KENYAN_PHONE_ERROR, normalizeKenyanPhone } from "./phone";

const details = {
  name: "Jane Wanjiku",
  phone: "0712345678",
  email: "",
  fulfilmentMethod: "COLLECTION" as const,
  dropoffAddress: "",
  pickupAddress: "PartyPlay shop, Nairobi",
  notes: "",
};

describe("Kenyan phone normalisation", () => {
  it.each([
    ["0712345678", "0712345678"],
    ["0112345678", "0112345678"],
    ["+254712345678", "0712345678"],
    ["254712345678", "0712345678"],
  ])("normalises %s to %s", (phone, expected) => {
    expect(bookingDetailsSchema.parse({ ...details, phone }).phone).toBe(expected);
  });

  it("normalises the transport-provider form", () => {
    const parsed = transportProviderFormSchema.parse({
      name: "Driver",
      phone: "+254 712 345 678",
      serviceArea: "",
      notes: "",
      isActive: true,
    });
    expect(parsed.phone).toBe("0712345678");
  });

  it.each(["071234567", "07123456789", "07123abc78"])("rejects %s", (phone) => {
    expect(normalizeKenyanPhone(phone)).toBeNull();
    const parsed = bookingDetailsSchema.safeParse({ ...details, phone });
    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues[0]?.message).toBe(KENYAN_PHONE_ERROR);
    }
  });
});
