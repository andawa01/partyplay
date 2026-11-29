import "dotenv/config";

import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

import bcrypt from "bcrypt";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("./lib/email", () => ({
  isEmailConfigured: vi.fn(() => false),
  sendEmail: vi.fn().mockResolvedValue(undefined),
  sendPasswordResetEmail: vi.fn().mockResolvedValue(undefined),
}));

import { createApp } from "./app";
import {
  DEV_MPESA_CALLBACK_SECRET,
  MPESA_CALLBACK_HEADER,
  mpesaCallbackSecret,
} from "./config/mpesa";
import { db, ensureClient } from "./config/db";
import { formatCalendarDate, todayInNairobi } from "./lib/dates";

const smokeDbAvailable = process.env.PARTYPLAY_SMOKE_DB === "run";

describe.skipIf(!smokeDbAvailable)("M-Pesa simulation", () => {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
  const phone = `01${String(Date.now()).slice(-8)}`;
  const email = `mpesa-${suffix}@example.test`;
  const password = "mpesa-test-password";
  const categorySlug = `mpesa-category-${suffix}`;
  const equipmentSlug = `mpesa-equipment-${suffix}`;
  const keyPrefix = `smoke-mpesa-${suffix}`;
  const startedAt = new Date();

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

  function callbackToken(): string {
    return mpesaCallbackSecret() ?? DEV_MPESA_CALLBACK_SECRET;
  }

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

  async function createBooking(offset: number) {
    const created = await api("POST", "/api/bookings", {
      body: {
        ...range(offset),
        fulfilmentMethod: "COLLECTION",
        pickupAddress: "PartyPlay store, Nairobi",
        customer: { name: "M-Pesa Test", phone },
        equipment: [{ equipmentId, quantity: 1 }],
      },
    });
    expect(created.status).toBe(201);
    const code = (created.body.data as { code: string }).code;
    return db.booking.findUniqueOrThrow({ where: { code } });
  }

  async function startMpesa(
    offset: number,
    options: { amount?: number; idempotencyKey?: string } = {},
  ) {
    const booking = await createBooking(offset);
    const response = await api("POST", `/api/admin/bookings/${booking.id}/payments/mpesa/stkpush`, {
      cookie,
      idempotencyKey: options.idempotencyKey,
      body: { amount: options.amount ?? 500, phone },
    });
    return { booking, response };
  }

  function callbackEnvelope(
    payment: { merchantRequestId: string | null; checkoutRequestId: string | null },
    options: {
      success?: boolean;
      receipt?: string;
      amount?: number;
      resultDesc?: string;
    } = {},
  ) {
    const success = options.success ?? true;
    return {
      Body: {
        stkCallback: {
          MerchantRequestID: payment.merchantRequestId ?? "merchant-test",
          CheckoutRequestID: payment.checkoutRequestId ?? "checkout-test",
          ResultCode: success ? 0 : 1032,
          ResultDesc:
            options.resultDesc ??
            (success
              ? "The service request is processed successfully."
              : "Request cancelled by user"),
          ...(success
            ? {
                CallbackMetadata: {
                  Item: [
                    { Name: "Amount", Value: options.amount ?? 500 },
                    {
                      Name: "MpesaReceiptNumber",
                      Value: options.receipt ?? `SIMTEST${suffix.slice(-6)}`,
                    },
                    { Name: "TransactionDate", Value: 20261129120000 },
                    { Name: "PhoneNumber", Value: Number(`254${phone.slice(1)}`) },
                  ],
                },
              }
            : {}),
        },
      },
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
          name: "M-Pesa Admin",
          role: "OWNER",
          password: await bcrypt.hash(password, 4),
        },
      })
    ).id;

    categoryId = (
      await db.category.create({
        data: { slug: categorySlug, name: `M-Pesa Category ${suffix}` },
      })
    ).id;

    equipmentId = (
      await db.equipment.create({
        data: {
          slug: equipmentSlug,
          name: `M-Pesa Equipment ${suffix}`,
          categoryId,
          pricingMode: "FLAT",
          flatPrice: "2000.00",
          inventory: { create: { total: 12 } },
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
    await db.auditLog.deleteMany({
      where: {
        OR: [
          { actorId: adminId },
          { action: "payment.mpesa.callback", createdAt: { gte: startedAt } },
        ],
      },
    });
    await db.admin.deleteMany({ where: { id: adminId } });

    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.$disconnect();
  }, 30_000);

  it("creates a pending Daraja-shaped STK payment and audits it", async () => {
    const { response } = await startMpesa(60);
    expect(response.status).toBe(200);

    const data = response.body.data as {
      MerchantRequestID: string;
      CheckoutRequestID: string;
      ResponseCode: string;
      CustomerMessage: string;
    };
    expect(data).toMatchObject({
      ResponseCode: "0",
      CustomerMessage: "Success. Request accepted for processing",
    });
    expect(data.CheckoutRequestID).toMatch(/^ws_CO_/);

    const payment = await db.payment.findUniqueOrThrow({
      where: { checkoutRequestId: data.CheckoutRequestID },
    });
    expect(payment).toMatchObject({
      method: "MPESA",
      status: "PENDING",
      amount: expect.anything(),
      payerPhone: phone,
      merchantRequestId: data.MerchantRequestID,
      providerRef: data.CheckoutRequestID,
    });
    expect(Number(payment.amount)).toBe(500);

    expect(
      await db.auditLog.count({
        where: {
          actorId: adminId,
          action: "payment.created",
          entityId: payment.id,
        },
      }),
    ).toBe(1);
  }, 30_000);

  it("deduplicates two concurrent STK pushes with the same key", async () => {
    const booking = await createBooking(62);
    const key = `${keyPrefix}-stk-concurrent`;
    const body = { amount: 500, phone };
    const path = `/api/admin/bookings/${booking.id}/payments/mpesa/stkpush`;

    const responses = await Promise.all([
      api("POST", path, { cookie, body, idempotencyKey: key }),
      api("POST", path, { cookie, body, idempotencyKey: key }),
    ]);

    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const checkoutIds = responses.map(
      (response) => (response.body.data as { CheckoutRequestID: string }).CheckoutRequestID,
    );
    expect(checkoutIds[0]).toBe(checkoutIds[1]);
    expect(await db.payment.count({ where: { bookingId: booking.id } })).toBe(1);
  }, 30_000);

  it("settles a real Daraja callback once and ignores the duplicate", async () => {
    const { booking, response } = await startMpesa(64);
    const checkoutId = (response.body.data as { CheckoutRequestID: string }).CheckoutRequestID;
    const payment = await db.payment.findUniqueOrThrow({
      where: { checkoutRequestId: checkoutId },
    });
    const receipt = `NLJ${suffix.replace(/\D/g, "").slice(-8)}`;
    const envelope = callbackEnvelope(payment, { receipt, amount: 500 });

    const first = await api("POST", "/api/payments/mpesa/callback", {
      body: envelope,
      headers: { [MPESA_CALLBACK_HEADER]: callbackToken() },
    });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ ResultCode: 0 });

    const paid = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(paid).toMatchObject({
      status: "PAID",
      providerRef: receipt,
      mpesaReceiptNumber: receipt,
      resultCode: 0,
    });
    expect(paid.rawCallback).toBeTruthy();
    expect(paid.callbackReceivedAt).toBeInstanceOf(Date);

    const settled = await db.booking.findUniqueOrThrow({ where: { id: booking.id } });
    expect(Number(settled.paidAmount)).toBe(500);
    expect(
      await db.auditLog.count({
        where: { action: "payment.mpesa.callback", entityId: payment.id },
      }),
    ).toBe(1);

    const duplicate = await api("POST", "/api/payments/mpesa/callback", {
      body: envelope,
      headers: { [MPESA_CALLBACK_HEADER]: callbackToken() },
    });
    expect(duplicate.status).toBe(200);
    expect(
      await db.auditLog.count({
        where: { action: "payment.mpesa.callback", entityId: payment.id },
      }),
    ).toBe(1);

    const unchanged = await db.booking.findUniqueOrThrow({ where: { id: booking.id } });
    expect(Number(unchanged.paidAmount)).toBe(500);
  }, 30_000);

  it("marks a failed callback failed without touching the booking total", async () => {
    const { booking, response } = await startMpesa(66);
    const checkoutId = (response.body.data as { CheckoutRequestID: string }).CheckoutRequestID;
    const payment = await db.payment.findUniqueOrThrow({
      where: { checkoutRequestId: checkoutId },
    });

    const failed = await api("POST", "/api/payments/mpesa/callback", {
      body: callbackEnvelope(payment, { success: false }),
      headers: { [MPESA_CALLBACK_HEADER]: callbackToken() },
    });
    expect(failed.status).toBe(200);

    const row = await db.payment.findUniqueOrThrow({ where: { id: payment.id } });
    expect(row).toMatchObject({
      status: "FAILED",
      resultCode: 1032,
      resultDesc: "Request cancelled by user",
    });
    expect(row.mpesaReceiptNumber).toBeNull();

    const unchanged = await db.booking.findUniqueOrThrow({ where: { id: booking.id } });
    expect(Number(unchanged.paidAmount)).toBe(0);
    expect(Number(unchanged.totalAmount)).toBe(2000);
  }, 30_000);

  it("runs the guarded simulation endpoint through the same settlement path", async () => {
    const { booking, response } = await startMpesa(68);
    const checkoutId = (response.body.data as { CheckoutRequestID: string }).CheckoutRequestID;

    const simulated = await api("POST", "/api/admin/payments/mpesa/simulate", {
      cookie,
      body: { checkoutRequestId: checkoutId, outcome: "SUCCESS" },
    });
    expect(simulated.status).toBe(200);

    const data = simulated.body.data as {
      duplicate: boolean;
      payment: { status: string; mpesaReceiptNumber: string | null };
      booking: { paidAmount: string };
    };
    expect(data.duplicate).toBe(false);
    expect(data.payment.status).toBe("PAID");
    expect(data.payment.mpesaReceiptNumber).toMatch(/^SIM/);
    expect(data.booking.paidAmount).toBe("500.00");

    const row = await db.payment.findUniqueOrThrow({ where: { checkoutRequestId: checkoutId } });
    expect(row.status).toBe("PAID");

    const settled = await db.booking.findUniqueOrThrow({ where: { id: booking.id } });
    expect(Number(settled.paidAmount)).toBe(500);
  }, 30_000);

  it("requires the callback token and rejects a malformed envelope", async () => {
    const unauthorizedResponse = await api("POST", "/api/payments/mpesa/callback", {
      body: { Body: { stkCallback: {} } },
    });
    expect(unauthorizedResponse.status).toBe(401);
    expect(unauthorizedResponse.body).toMatchObject({ code: "MPESA_CALLBACK_UNAUTHORIZED" });

    const malformed = await api("POST", "/api/payments/mpesa/callback", {
      body: { Body: { stkCallback: { CheckoutRequestID: "only-an-id" } } },
      headers: { [MPESA_CALLBACK_HEADER]: callbackToken() },
    });
    expect(malformed.status).toBe(400);
    expect(malformed.body).toMatchObject({ code: "VALIDATION_ERROR" });
  }, 30_000);

  it("audits manual payment create, update, delete and refund", async () => {
    const refundBooking = await createBooking(70);
    const paidAt = new Date().toISOString();
    const recorded = await api("POST", `/api/admin/bookings/${refundBooking.id}/payments`, {
      cookie,
      body: { amount: 2000, method: "CASH", paidAt },
    });
    expect(recorded.status).toBe(201);
    const paymentId = (recorded.body.data as { payment: { id: string } }).payment.id;

    const updated = await api("PATCH", `/api/admin/payments/${paymentId}`, {
      cookie,
      body: { providerRef: "MANUAL-REF-1" },
    });
    expect(updated.status).toBe(200);
    expect(updated.body.data).toMatchObject({
      payment: { providerRef: "MANUAL-REF-1" },
    });

    const refunded = await api("POST", `/api/admin/payments/${paymentId}/refunds`, {
      cookie,
      body: {
        amount: 500,
        reason: "Customer reduced the booking",
        reference: "REF-AUDIT-1",
        refundedAt: paidAt,
      },
    });
    expect(refunded.status).toBe(201);

    const actions = await db.auditLog.findMany({
      where: { actorId: adminId, entityId: paymentId },
      select: { action: true, metadata: true },
      orderBy: { createdAt: "asc" },
    });
    expect(actions.map((row) => row.action)).toEqual([
      "payment.created",
      "payment.updated",
      "payment.refunded",
    ]);
    expect(actions[1]?.metadata).toMatchObject({
      before: { providerRef: null },
      after: { providerRef: "MANUAL-REF-1" },
    });
    expect(actions[2]?.metadata).toMatchObject({
      amount: "500.00",
      reason: "Customer reduced the booking",
      reference: "REF-AUDIT-1",
      refundedById: adminId,
    });

    const refund = await db.paymentRefund.findFirstOrThrow({
      where: { paymentId },
      select: {
        amount: true,
        reason: true,
        reference: true,
        refundedAt: true,
        refundedById: true,
      },
    });
    expect(refund).toMatchObject({
      reason: "Customer reduced the booking",
      reference: "REF-AUDIT-1",
      refundedById: adminId,
    });
    expect(Number(refund.amount)).toBe(500);
    expect(refund.refundedAt).toBeInstanceOf(Date);

    const deleteBooking = await createBooking(72);
    const deletable = await api("POST", `/api/admin/bookings/${deleteBooking.id}/payments`, {
      cookie,
      body: { amount: 500, method: "CASH", paidAt },
    });
    expect(deletable.status).toBe(201);
    const deleteId = (deletable.body.data as { payment: { id: string } }).payment.id;
    expect((await api("DELETE", `/api/admin/payments/${deleteId}`, { cookie })).status).toBe(200);

    expect(
      await db.auditLog.count({
        where: { actorId: adminId, action: "payment.deleted", entityId: deleteId },
      }),
    ).toBe(1);
    expect(await db.payment.count({ where: { id: deleteId } })).toBe(0);
  }, 30_000);

  it("rejects a second payment with the same M-Pesa receipt", async () => {
    const first = await startMpesa(74);
    const second = await startMpesa(76);
    const firstCheckout = (first.response.body.data as { CheckoutRequestID: string })
      .CheckoutRequestID;
    const secondCheckout = (second.response.body.data as { CheckoutRequestID: string })
      .CheckoutRequestID;
    const firstPayment = await db.payment.findUniqueOrThrow({
      where: { checkoutRequestId: firstCheckout },
    });
    const secondPayment = await db.payment.findUniqueOrThrow({
      where: { checkoutRequestId: secondCheckout },
    });
    const receipt = `DUP${suffix.replace(/\D/g, "").slice(-8)}`;

    const accepted = await api("POST", "/api/payments/mpesa/callback", {
      body: callbackEnvelope(firstPayment, { receipt }),
      headers: { [MPESA_CALLBACK_HEADER]: callbackToken() },
    });
    expect(accepted.status).toBe(200);

    const rejected = await api("POST", "/api/payments/mpesa/callback", {
      body: callbackEnvelope(secondPayment, { receipt }),
      headers: { [MPESA_CALLBACK_HEADER]: callbackToken() },
    });
    expect(rejected.status).toBe(409);
    expect(rejected.body).toMatchObject({ code: "DUPLICATE_VALUE" });

    const unchanged = await db.payment.findUniqueOrThrow({ where: { id: secondPayment.id } });
    expect(unchanged.status).toBe("PENDING");
  }, 30_000);
});
