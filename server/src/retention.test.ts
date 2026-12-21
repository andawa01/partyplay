import "dotenv/config";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { db, ensureClient } from "./config/db";
import { ANONYMISED_CUSTOMER_NAME, runRetention } from "./services/retention";

const smokeDbAvailable = process.env.PARTYPLAY_SMOKE_DB === "run";

describe.skipIf(!smokeDbAvailable)("retention", () => {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
  let customerId = "";
  let bookingId = "";
  let activeCustomerId = "";

  const oldDate = new Date();
  oldDate.setFullYear(oldDate.getFullYear() - 2);
  const recentDate = new Date();

  beforeAll(async () => {
    await ensureClient();

    const customer = await db.customer.create({
      data: {
        name: "Retention Test Customer",
        email: `retention-${suffix}@example.test`,
        phone: "0712345678",
      },
      select: { id: true },
    });
    customerId = customer.id;

    const booking = await db.booking.create({
      data: {
        customerId,
        startDate: oldDate,
        endDate: oldDate,
        status: "CANCELLED",
        totalAmount: 0,
        notes: "Personal note",
        pickupAddress: "12 Test Street",
      },
      select: { id: true },
    });
    bookingId = booking.id;

    // Same customer has a recent booking, so their contact details must survive.
    const activeCustomer = await db.customer.create({
      data: {
        name: "Active Retention Customer",
        email: `retention-active-${suffix}@example.test`,
        phone: "0723456789",
      },
      select: { id: true },
    });
    activeCustomerId = activeCustomer.id;

    await db.booking.create({
      data: {
        customerId: activeCustomerId,
        startDate: oldDate,
        endDate: oldDate,
        status: "CANCELLED",
        totalAmount: 0,
        notes: "Old request",
      },
    });
    await db.booking.create({
      data: {
        customerId: activeCustomerId,
        startDate: recentDate,
        endDate: recentDate,
        status: "CONFIRMED",
        totalAmount: 0,
      },
    });
  });

  afterAll(async () => {
    await db.booking.deleteMany({ where: { customerId: { in: [customerId, activeCustomerId] } } });
    await db.customer.deleteMany({ where: { id: { in: [customerId, activeCustomerId] } } });
  });

  it("dry run reports the work without changing anything", async () => {
    const report = await runRetention({ dryRun: true });

    expect(report.dryRun).toBe(true);
    expect(report.counts.bookingsAnonymised).toBeGreaterThanOrEqual(2);

    const booking = await db.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(booking.notes).toBe("Personal note");
    const customer = await db.customer.findUniqueOrThrow({ where: { id: customerId } });
    expect(customer.name).toBe("Retention Test Customer");
  });

  it("anonymises stale requests but keeps a customer with a recent booking", async () => {
    const report = await runRetention({ dryRun: false });

    expect(report.counts.bookingsAnonymised).toBeGreaterThanOrEqual(2);

    const booking = await db.booking.findUniqueOrThrow({ where: { id: bookingId } });
    expect(booking.notes).toBeNull();
    expect(booking.pickupAddress).toBeNull();

    const customer = await db.customer.findUniqueOrThrow({ where: { id: customerId } });
    expect(customer.name).toBe(ANONYMISED_CUSTOMER_NAME);
    expect(customer.phone).toBeNull();
    expect(customer.email).toBeNull();

    const activeCustomer = await db.customer.findUniqueOrThrow({ where: { id: activeCustomerId } });
    expect(activeCustomer.name).toBe("Active Retention Customer");
    expect(activeCustomer.phone).toBe("0723456789");
  });
});
