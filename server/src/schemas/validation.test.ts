import { describe, expect, it } from "vitest";

import {
  changePasswordSchema,
  forgotPasswordSchema,
  loginSchema,
  PASSWORD_MIN_LENGTH,
  resetPasswordSchema,
} from "./auth";
import { createBookingSchema } from "./bookings";
import { PHONE_ERROR } from "./common";
import { createPaymentSchema, refundPaymentSchema } from "./payments";
import { updateSettingsSchema } from "./settings";
import { createTransportProviderSchema } from "./transport-providers";

const booking = {
  customer: { name: "Jane Wanjiku", phone: "0712345678" },
  startDate: "2026-12-01",
  endDate: "2026-12-02",
  packages: [],
  equipment: [{ equipmentId: "equipment-1", quantity: 1 }],
  fulfilmentMethod: "COLLECTION",
  pickupAddress: "Bounciellepartyevents shop, Nairobi",
};

describe("phone validation", () => {
  it("accepts and normalises every common Kenyan form", () => {
    for (const phone of ["0712345678", "+254712345678", "254712345678", "+254 712 345 678"]) {
      const parsed = createBookingSchema.parse({
        ...booking,
        customer: { ...booking.customer, phone },
      });
      expect(parsed.customer.phone).toBe("0712345678");
    }
  });

  it.each(["071234567", "07123456789", "+25471234567", "0712 345 678 ext", "07123abc78"])(
    "rejects %s",
    (phone) => {
      const result = createBookingSchema.safeParse({
        ...booking,
        customer: { ...booking.customer, phone },
      });
      expect(result.success).toBe(false);
      if (!result.success) {
        expect(result.error.issues[0]?.message).toBe(PHONE_ERROR);
      }
    },
  );

  it("applies the same rule to transport providers", () => {
    expect(
      createTransportProviderSchema.parse({ name: "Driver", phone: "+254712345678" }).phone,
    ).toBe("0712345678");
    expect(
      createTransportProviderSchema.safeParse({ name: "Driver", phone: "071234567" }).success,
    ).toBe(false);
  });

  it("applies to configured contact numbers", () => {
    expect(updateSettingsSchema.safeParse({ contactPhone: "0712345678" }).success).toBe(true);
    expect(updateSettingsSchema.safeParse({ contactPhone: "071234567" }).success).toBe(false);
  });
});

describe("payment amount validation", () => {
  it("accepts an amount with two decimals", () => {
    expect(createPaymentSchema.safeParse({ amount: 500.25, method: "CASH" }).success).toBe(true);
    expect(
      refundPaymentSchema.safeParse({ amount: 500.25, reason: "Partial refund" }).success,
    ).toBe(true);
  });

  it.each([0, -1, 0.001, 1.999])("rejects a non-positive or over-precise amount: %s", (amount) => {
    expect(createPaymentSchema.safeParse({ amount, method: "CASH" }).success).toBe(false);
    expect(refundPaymentSchema.safeParse({ amount, reason: "Refund" }).success).toBe(false);
  });

  it("requires a reason for a refund", () => {
    expect(refundPaymentSchema.safeParse({ amount: 100, reason: "  " }).success).toBe(false);
  });
});

describe("email validation", () => {
  it("normalises a valid customer email", () => {
    const result = createBookingSchema.safeParse({
      ...booking,
      customer: { ...booking.customer, email: "  Jane@Example.COM " },
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.customer.email).toBe("jane@example.com");
    }
  });

  it("rejects a malformed customer email", () => {
    const result = createBookingSchema.safeParse({
      ...booking,
      customer: { ...booking.customer, email: "jane.example.com" },
    });
    expect(result.success).toBe(false);
  });

  it("keeps email optional for a booking", () => {
    expect(createBookingSchema.safeParse(booking).success).toBe(true);
  });

  it("validates login and contact emails", () => {
    expect(
      loginSchema.safeParse({ email: "owner@partyplay.co.ke", password: "secret" }).success,
    ).toBe(true);
    expect(loginSchema.safeParse({ email: "not-an-email", password: "secret" }).success).toBe(
      false,
    );
    expect(updateSettingsSchema.safeParse({ contactEmail: "hello@partyplay.co.ke" }).success).toBe(
      true,
    );
    expect(updateSettingsSchema.safeParse({ contactEmail: "hello" }).success).toBe(false);
  });
});

describe("password validation", () => {
  const change = (newPassword: string) =>
    changePasswordSchema.safeParse({ currentPassword: "old-password", newPassword });

  it("requires at least 8 characters", () => {
    expect(PASSWORD_MIN_LENGTH).toBe(8);
    expect(change("Password1").success).toBe(true);
    expect(change("Pass123").success).toBe(false);
  });

  it.each([
    ["PASSWORD1", "Password must include a lowercase letter"],
    ["password1", "Password must include an uppercase letter"],
    ["Password", "Password must include a number"],
  ])("rejects %s when a character class is missing", (password, message) => {
    const result = change(password);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe(message);
    }
  });

  it("caps passwords below bcrypt's 72-byte limit", () => {
    expect(change(`Aa1${"a".repeat(197)}`).success).toBe(true);
    expect(change(`Aa1${"a".repeat(198)}`).success).toBe(false);
  });
});

describe("forgot password validation", () => {
  it("normalises a valid admin email", () => {
    const result = forgotPasswordSchema.safeParse({ email: "  Owner@Example.COM " });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.email).toBe("owner@example.com");
    }
  });

  it("rejects a malformed admin email", () => {
    expect(forgotPasswordSchema.safeParse({ email: "owner" }).success).toBe(false);
  });
});

describe("password reset validation", () => {
  const token = "a".repeat(43);

  it("accepts a strong password with a valid token", () => {
    expect(resetPasswordSchema.safeParse({ token, newPassword: "Password1" }).success).toBe(true);
  });

  it("rejects malformed tokens and weak passwords", () => {
    expect(
      resetPasswordSchema.safeParse({ token: "short", newPassword: "Password1" }).success,
    ).toBe(false);
    expect(
      resetPasswordSchema.safeParse({ token: "not a token", newPassword: "Password1" }).success,
    ).toBe(false);
    expect(resetPasswordSchema.safeParse({ token, newPassword: "password" }).success).toBe(false);
  });
});
