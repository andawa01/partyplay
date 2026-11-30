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
import { db, ensureClient } from "./config/db";

const smokeDbAvailable = process.env.PARTYPLAY_SMOKE_DB === "run";

describe.skipIf(!smokeDbAvailable)("catalogue and settings audit trails", () => {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 10_000)}`;
  const email = `catalogue-audit-${suffix}@example.test`;
  const password = "catalogue-audit-password";
  const categorySlug = `catalogue-audit-category-${suffix}`;
  const equipmentSlug = `catalogue-audit-equipment-${suffix}`;
  const packageSlug = `catalogue-audit-package-${suffix}`;
  const offerSlug = `catalogue-audit-offer-${suffix}`;

  let server: Server;
  let base: string;
  let cookie = "";
  let csrfToken = "";
  let adminId: string;
  let categoryId: string;
  let equipmentId: string;
  let packageId: string;
  let offerId: string;

  type Json = Record<string, unknown>;
  type Snapshot = Record<string, unknown>;

  async function api(
    method: string,
    path: string,
    options: { body?: unknown; cookie?: string } = {},
  ): Promise<{ status: number; body: Json }> {
    const unsafe = ["POST", "PUT", "PATCH", "DELETE"].includes(method);
    const cookieHeader = options.cookie ? `${options.cookie}; pp_csrf=${csrfToken}` : undefined;
    const response = await fetch(base + path, {
      method,
      headers: {
        ...(options.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
        ...(unsafe && options.cookie && csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
      },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });

    const text = await response.text();
    return { status: response.status, body: text ? (JSON.parse(text) as Json) : {} };
  }

  async function auditSnapshot(
    action: string,
    entityId: string,
  ): Promise<{ before: Snapshot | null; after: Snapshot | null }> {
    const row = await db.auditLog.findFirst({
      where: { actorId: adminId, action, entityId },
      orderBy: { createdAt: "desc" },
    });
    expect(row).not.toBeNull();
    return row!.metadata as { before: Snapshot | null; after: Snapshot | null };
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
          name: "Catalogue Audit Admin",
          role: "OWNER",
          password: await bcrypt.hash(password, 4),
        },
      })
    ).id;

    categoryId = (
      await db.category.create({
        data: { slug: categorySlug, name: `Catalogue Audit Category ${suffix}` },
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

    await db.auditLog.deleteMany({ where: { actorId: adminId } });
    await db.siteSetting.deleteMany({ where: { adminId } });
    await db.offer.deleteMany({ where: { slug: offerSlug } });
    await db.package.deleteMany({ where: { slug: packageSlug } });
    await db.equipmentBlackout.deleteMany({ where: { equipmentId } }).catch(() => undefined);
    await db.equipment.deleteMany({ where: { slug: equipmentSlug } });
    await db.category.deleteMany({ where: { id: categoryId } });
    await db.admin.deleteMany({ where: { id: adminId } });

    await new Promise<void>((resolve) => server.close(() => resolve()));
    await db.$disconnect();
  }, 30_000);

  it("audits equipment price and inventory before/after values", async () => {
    const created = await api("POST", "/api/admin/equipment", {
      cookie,
      body: {
        slug: equipmentSlug,
        name: `Catalogue Audit Equipment ${suffix}`,
        categoryId,
        pricingMode: "PER_DAY",
        pricePerDay: 1000,
        minQuantity: 1,
        maxQuantity: 5,
      },
    });
    expect(created.status).toBe(201);
    equipmentId = (created.body.data as { id: string }).id;

    const createAudit = await auditSnapshot("catalogue.equipment.created", equipmentId);
    expect(createAudit.before).toBeNull();
    expect(createAudit.after).toMatchObject({ pricePerDay: "1000.00", inventoryTotal: 0 });

    const updated = await api("PATCH", `/api/admin/equipment/${equipmentId}`, {
      cookie,
      body: { pricePerDay: 1250 },
    });
    expect(updated.status).toBe(200);

    const priceAudit = await auditSnapshot("catalogue.equipment.updated", equipmentId);
    expect(priceAudit.before).toMatchObject({ pricePerDay: "1000.00" });
    expect(priceAudit.after).toMatchObject({ pricePerDay: "1250.00" });

    const inventory = await api("PUT", `/api/admin/equipment/${equipmentId}/inventory`, {
      cookie,
      body: { total: 7 },
    });
    expect(inventory.status).toBe(200);

    const inventoryAudit = await auditSnapshot(
      "catalogue.equipment.inventory.updated",
      equipmentId,
    );
    expect(inventoryAudit.before).toMatchObject({ inventoryTotal: 0 });
    expect(inventoryAudit.after).toMatchObject({ inventoryTotal: 7 });
  }, 30_000);

  it("audits package prices and item replacements", async () => {
    const created = await api("POST", "/api/admin/packages", {
      cookie,
      body: {
        slug: packageSlug,
        name: `Catalogue Audit Package ${suffix}`,
        price: 3000,
        minQuantity: 1,
      },
    });
    expect(created.status).toBe(201);
    packageId = (created.body.data as { id: string }).id;

    const createAudit = await auditSnapshot("catalogue.package.created", packageId);
    expect(createAudit.before).toBeNull();
    expect(createAudit.after).toMatchObject({ price: "3000.00", items: [] });

    const updated = await api("PATCH", `/api/admin/packages/${packageId}`, {
      cookie,
      body: { price: 3500 },
    });
    expect(updated.status).toBe(200);

    const priceAudit = await auditSnapshot("catalogue.package.updated", packageId);
    expect(priceAudit.before).toMatchObject({ price: "3000.00" });
    expect(priceAudit.after).toMatchObject({ price: "3500.00" });

    const items = await api("PUT", `/api/admin/packages/${packageId}/items`, {
      cookie,
      body: { items: [{ equipmentId, quantity: 2 }] },
    });
    expect(items.status).toBe(200);

    const itemsAudit = await auditSnapshot("catalogue.package.items.updated", packageId);
    expect(itemsAudit.before).toMatchObject({ items: [] });
    expect(itemsAudit.after).toMatchObject({
      items: [{ equipmentId, equipmentName: expect.any(String), quantity: 2 }],
    });

    const deleted = await api("DELETE", `/api/admin/packages/${packageId}`, { cookie });
    expect(deleted.status).toBe(204);

    const deleteAudit = await auditSnapshot("catalogue.package.deleted", packageId);
    expect(deleteAudit.after).toBeNull();
    expect(deleteAudit.before).toMatchObject({ price: "3500.00" });
  }, 30_000);

  it("audits offer discount changes", async () => {
    const created = await api("POST", "/api/admin/offers", {
      cookie,
      body: {
        slug: offerSlug,
        name: `Catalogue Audit Offer ${suffix}`,
        discountType: "FIXED_AMOUNT",
        discountValue: 500,
        appliesTo: "ALL_BOOKINGS",
      },
    });
    expect(created.status).toBe(201);
    offerId = (created.body.data as { id: string }).id;

    const createAudit = await auditSnapshot("catalogue.offer.created", offerId);
    expect(createAudit.before).toBeNull();
    expect(createAudit.after).toMatchObject({ discountValue: "500.00" });

    const updated = await api("PATCH", `/api/admin/offers/${offerId}`, {
      cookie,
      body: { discountValue: 750 },
    });
    expect(updated.status).toBe(200);

    const updateAudit = await auditSnapshot("catalogue.offer.updated", offerId);
    expect(updateAudit.before).toMatchObject({ discountValue: "500.00" });
    expect(updateAudit.after).toMatchObject({ discountValue: "750.00" });

    const deleted = await api("DELETE", `/api/admin/offers/${offerId}`, { cookie });
    expect(deleted.status).toBe(204);

    const deleteAudit = await auditSnapshot("catalogue.offer.deleted", offerId);
    expect(deleteAudit.after).toBeNull();
    expect(deleteAudit.before).toMatchObject({ discountValue: "750.00" });
  }, 30_000);

  it("audits blackout creation and deletion with the affected equipment", async () => {
    const created = await api("POST", "/api/admin/blackouts", {
      cookie,
      body: {
        equipmentId,
        startDate: "2027-01-10",
        endDate: "2027-01-12",
        reason: "Maintenance",
      },
    });
    expect(created.status).toBe(201);
    const blackoutId = (created.body.data as { id: string }).id;

    const createAudit = await auditSnapshot("catalogue.blackout.created", blackoutId);
    expect(createAudit.before).toBeNull();
    expect(createAudit.after).toMatchObject({
      equipmentId,
      startDate: "2027-01-10",
      endDate: "2027-01-12",
      reason: "Maintenance",
    });

    const deleted = await api("DELETE", `/api/admin/blackouts/${blackoutId}`, { cookie });
    expect(deleted.status).toBe(204);

    const deleteAudit = await auditSnapshot("catalogue.blackout.deleted", blackoutId);
    expect(deleteAudit.after).toBeNull();
    expect(deleteAudit.before).toMatchObject({ reason: "Maintenance" });
  }, 30_000);

  it("audits settings changes including the hold window", async () => {
    const first = await api("PUT", "/api/admin/settings", {
      cookie,
      body: { businessName: "Audit Test", holdMinutes: 45, defaultDurationDays: 2 },
    });
    expect(first.status).toBe(200);

    const firstAudit = await db.auditLog.findFirst({
      where: { actorId: adminId, action: "settings.updated" },
      orderBy: { createdAt: "asc" },
    });
    expect(firstAudit).not.toBeNull();
    const firstMetadata = firstAudit!.metadata as {
      before: Snapshot | null;
      after: Snapshot | null;
    };
    expect(firstMetadata.before).toBeNull();
    expect(firstMetadata.after).toMatchObject({ holdMinutes: 45, defaultDurationDays: 2 });

    const second = await api("PUT", "/api/admin/settings", {
      cookie,
      body: { holdMinutes: 60 },
    });
    expect(second.status).toBe(200);

    const secondAudit = await db.auditLog.findFirst({
      where: { actorId: adminId, action: "settings.updated" },
      orderBy: { createdAt: "desc" },
    });
    const secondMetadata = secondAudit!.metadata as {
      before: Snapshot | null;
      after: Snapshot | null;
    };
    expect(secondMetadata.before).toMatchObject({ holdMinutes: 45, businessName: "Audit Test" });
    expect(secondMetadata.after).toMatchObject({ holdMinutes: 60, businessName: "Audit Test" });
  }, 30_000);
});
