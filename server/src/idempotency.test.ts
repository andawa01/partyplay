import "dotenv/config";

import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

import bcrypt from "bcrypt";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The test environment may hold real mail credentials; booking acknowledgements must not
// leave the process while this suite exercises the write paths.
vi.mock("./lib/email", () => ({
  isEmailConfigured: vi.fn(() => false),
  sendEmail: vi.fn().mockResolvedValue(undefined),
  sendPasswordResetEmail: vi.fn().mockResolvedValue(undefined),
}));

import { createApp } from "./app";
import { db, ensureClient } from "./config/db";
import { formatCalendarDate, todayInNairobi } from "./lib/dates";

/**
 * End-to-end idempotency coverage for the two writes that can duplicate money or stock.
 * A separate app instance keeps this file's public booking limiter independent from the
 * main smoke suite, which already uses most of its ten requests.
 */
const smokeDbAvailable = process.env.PARTYPLAY_SMOKE_DB === "run";

describe.skipIf(!smokeDbAvailable)("idempotency keys", () => {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
  const phone = `01${String(Date.now()).slice(-8)}`;
  const email = `idem-${suffix}@example.test`;
  const password = "idempotency-test-password";
  const categorySlug = `idem-category-${suffix}`;
  const equipmentSlug = `idem-equipment-${suffix}`;
  const keyPrefix = `smoke-idem-${suffix}`;

  const today = todayInNairobi();
  const range = (offset: number) => ({
    startDate: formatCalendarDate(new Date(today.getTime() + offset * 86_400_000)),
    endDate: formatCalendarDate(new Date(today.getTime() + (offset + 1) * 86_400_000)),
  });

  let server: Server;
  let base: string;
  let cookie = "";
  let csrfToken = "";
  let adminId: string;
  let categoryId: string;
  let equipmentId: string;

  type Json = Record<string, unknown>;

  async function api(
    method: string,
    path: string,
    options: {
      body?: unknown;
      cookie?: string;
      idempotencyKey?: string;
      headers?: Record<string, string>;
    } = {},
  ): Promise<{ status: number; body: Json }> {
    const unsafe = ["POST", "PUT", "PATCH", "DELETE"].includes(method);
    const cookieHeader = options.cookie ? `${options.cookie}; pp_csrf=${csrfToken}` : undefined;
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
        ...(unsafe && options.cookie && csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
        ...(options.idempotencyKey ? { "Idempotency-Key": options.idempotencyKey } : {}),
        ...options.headers,
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });

    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as Json) : {} };
  }

  function bookingBody(offset: number, quantity = 1) {
    return {
      ...range(offset),
      fulfilmentMethod: "COLLECTION",
      pickupAddress: "PartyPlay store, Nairobi",
      customer: { name: "Idempotency Test", phone },
      equipment: [{ equipmentId, quantity }],
    };
  }

  beforeAll(async () => {
    await ensureClient();

    const app = createApp();
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    adminId = (
      await db.admin.create({
        data: {
          email,
          name: "Idempotency Admin",
          role: "OWNER",
          password: await bcrypt.hash(password, 4),
        },
      })
    ).id;

    categoryId = (
      await db.category.create({
        data: { slug: categorySlug, name: `Idempotency Category ${suffix}` },
      })
    ).id;

    equipmentId = (
      await db.equipment.create({
        data: {
          slug: equipmentSlug,
          name: `Idempotency Equipment ${suffix}`,
          categoryId,
          pricingMode: "FLAT",
          flatPrice: "2000.00",
          inventory: { create: { total: 5 } },
        },
      })
    ).id;

    const login = await fetch(base + "/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
    expect(login.status).toBe(200);

    const setCookies =
      (login.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie?.() ?? [];
    const sessionCookie = setCookies.find((value) => value.startsWith("pt_sess="));
    const csrfCookie = setCookies.find((value) => value.startsWith("pp_csrf="));
    expect(sessionCookie).toBeDefined();
    expect(csrfCookie).toBeDefined();
    cookie = sessionCookie!.split(";")[0];
    csrfToken = csrfCookie!.split(";")[0].slice("pp_csrf=".length);
  }, 30_000);

  afterAll(async () => {
    if (!server) {
      await db.$disconnect().catch(() => undefined);
      return;
    }

    const bookings = await db.booking.findMany({
      where: { customer: { phone } },
      select: { id: true },
    });
    const bookingIds = bookings.map((row) => row.id);

    await db.paymentRefund.deleteMany({ where: { payment: { bookingId: { in: bookingIds } } } });
    await db.payment.deleteMany({ where: { bookingId: { in: bookingIds } } });
    await db.booking.deleteMany({ where: { id: { in: bookingIds } } });
    await db.customer.deleteMany({ where: { phone } });
    await db.equipment.deleteMany({ where: { id: equipmentId } });
    await db.category.deleteMany({ where: { id: categoryId } });
    await db.idempotencyKey.deleteMany({ where: { key: { startsWith: keyPrefix } } });
    await db.auditLog.deleteMany({ where: { actorId: adminId } });
    await db.admin.deleteMany({ where: { id: adminId } });

    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.$disconnect();
  }, 30_000);

  it("returns one booking for two concurrent submissions with the same key", async () => {
    const key = `${keyPrefix}-booking-concurrent`;
    const body = bookingBody(40);

    const responses = await Promise.all([
      api("POST", "/api/bookings", { body, idempotencyKey: key }),
      api("POST", "/api/bookings", { body, idempotencyKey: key }),
    ]);

    expect(responses.map((response) => response.status)).toEqual([201, 201]);
    const codes = responses.map((response) => (response.body.data as { code: string }).code);
    expect(codes[0]).toBe(codes[1]);

    expect(await db.booking.count({ where: { customer: { phone } } })).toBe(1);

    const record = await db.idempotencyKey.findUniqueOrThrow({
      where: { key_scope: { key, scope: "booking.create" } },
    });
    expect(record).toMatchObject({
      state: "COMPLETED",
      statusCode: 201,
      actorType: "CUSTOMER",
    });
  }, 30_000);

  it("rejects a different body on a key that already completed", async () => {
    const key = `${keyPrefix}-booking-conflict`;
    const first = await api("POST", "/api/bookings", {
      body: bookingBody(42),
      idempotencyKey: key,
    });
    expect(first.status).toBe(201);

    const changed = await api("POST", "/api/bookings", {
      body: bookingBody(42, 2),
      idempotencyKey: key,
    });
    expect(changed.status).toBe(409);
    expect(changed.body).toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });

    expect(
      await db.booking.count({
        where: {
          customer: { phone },
          startDate: new Date(`${range(42).startDate}T00:00:00.000Z`),
        },
      }),
    ).toBe(1);
  }, 30_000);

  it("treats an expired key as a new request", async () => {
    const key = `${keyPrefix}-booking-expired`;
    const first = await api("POST", "/api/bookings", {
      body: bookingBody(44),
      idempotencyKey: key,
    });
    expect(first.status).toBe(201);

    await db.idempotencyKey.update({
      where: { key_scope: { key, scope: "booking.create" } },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });

    // Different body on purpose: expiry must allow reuse without a key-reuse conflict.
    const second = await api("POST", "/api/bookings", {
      body: bookingBody(44, 2),
      idempotencyKey: key,
    });
    expect(second.status).toBe(201);
    expect((second.body.data as { code: string }).code).not.toBe(
      (first.body.data as { code: string }).code,
    );
    expect(
      await db.booking.count({
        where: {
          customer: { phone },
          startDate: new Date(`${range(44).startDate}T00:00:00.000Z`),
        },
      }),
    ).toBe(2);

    const record = await db.idempotencyKey.findUniqueOrThrow({
      where: { key_scope: { key, scope: "booking.create" } },
    });
    expect(record.state).toBe("COMPLETED");
  }, 30_000);

  it("returns one payment for two concurrent submissions with the same key", async () => {
    const created = await api("POST", "/api/bookings", { body: bookingBody(46) });
    expect(created.status).toBe(201);
    const code = (created.body.data as { code: string }).code;
    const booking = await db.booking.findUniqueOrThrow({ where: { code } });

    const key = `${keyPrefix}-payment-concurrent`;
    const body = { amount: 500, method: "CASH", paidAt: new Date().toISOString() };
    const path = `/api/admin/bookings/${booking.id}/payments`;

    const responses = await Promise.all([
      api("POST", path, { cookie, body, idempotencyKey: key }),
      api("POST", path, { cookie, body, idempotencyKey: key }),
    ]);

    expect(responses.map((response) => response.status)).toEqual([201, 201]);
    const paymentIds = responses.map(
      (response) => (response.body.data as { payment: { id: string } }).payment.id,
    );
    expect(paymentIds[0]).toBe(paymentIds[1]);
    expect(await db.payment.count({ where: { bookingId: booking.id } })).toBe(1);

    const changed = await api("POST", path, {
      cookie,
      body: { amount: 600, method: "CASH", paidAt: body.paidAt },
      idempotencyKey: key,
    });
    expect(changed.status).toBe(409);
    expect(changed.body).toMatchObject({ code: "IDEMPOTENCY_KEY_REUSED" });

    const record = await db.idempotencyKey.findUniqueOrThrow({
      where: { key_scope: { key, scope: `payment.create:${booking.id}` } },
    });
    expect(record).toMatchObject({
      state: "COMPLETED",
      statusCode: 201,
      actorType: "ADMIN",
      actorId: adminId,
    });
  }, 30_000);
});
