import type { Request, Response } from "express";

import { unauthorized } from "../lib/api-error";
import { idParamsSchema, idempotencyKeySchema } from "../schemas/common";
import {
  adminBookingListQuerySchema,
  bookingCodeParamsSchema,
  createBookingSchema,
  guestCancelSchema,
  guestRescheduleSchema,
  quoteBookingSchema,
  updateBookingDetailsSchema,
  updateBookingStatusSchema,
  updateBookingTransportSchema,
} from "../schemas/bookings";
import * as bookings from "../services/bookings";
import { IDEMPOTENCY_HEADER } from "../services/idempotency";

export async function createBooking(req: Request, res: Response): Promise<void> {
  const input = createBookingSchema.parse(req.body);
  const rawKey = req.get(IDEMPOTENCY_HEADER);
  const idempotencyKey = rawKey === undefined ? undefined : idempotencyKeySchema.parse(rawKey);
  const result = await bookings.createBookingRequest(
    input,
    idempotencyKey === undefined ? undefined : { key: idempotencyKey },
  );
  res.status(result.statusCode).json(result.body);
}

export async function quoteBooking(req: Request, res: Response): Promise<void> {
  const input = quoteBookingSchema.parse(req.body);
  res.json({ data: await bookings.quoteBookingRequest(input) });
}

export async function getBooking(req: Request, res: Response): Promise<void> {
  const { code } = bookingCodeParamsSchema.parse(req.params);
  res.json({ data: await bookings.getBookingByCode(code) });
}

export async function cancelBookingAsGuest(req: Request, res: Response): Promise<void> {
  const { code } = bookingCodeParamsSchema.parse(req.params);
  const input = guestCancelSchema.parse(req.body);
  res.json({ data: await bookings.cancelBookingAsGuest(code, input) });
}

export async function rescheduleBookingAsGuest(req: Request, res: Response): Promise<void> {
  const { code } = bookingCodeParamsSchema.parse(req.params);
  const input = guestRescheduleSchema.parse(req.body);
  res.json({ data: await bookings.rescheduleBookingAsGuest(code, input) });
}

// ---------------------------------------------------------------------------
// Admin (F8). `requireAdmin` has already attached the session.
// ---------------------------------------------------------------------------

function adminId(req: Request): string {
  const id = req.admin?.id;
  if (!id) {
    throw unauthorized("Authentication required");
  }
  return id;
}

export async function listAdminBookings(req: Request, res: Response): Promise<void> {
  const query = adminBookingListQuerySchema.parse(req.query);
  res.json(await bookings.listAdminBookings(query));
}

export async function getAdminBooking(req: Request, res: Response): Promise<void> {
  const { id } = idParamsSchema.parse(req.params);
  res.json({ data: await bookings.getAdminBookingById(id) });
}

export async function updateBookingStatus(req: Request, res: Response): Promise<void> {
  const { id } = idParamsSchema.parse(req.params);
  const input = updateBookingStatusSchema.parse(req.body);
  res.json({ data: await bookings.changeBookingStatus(id, input, adminId(req)) });
}

export async function updateBookingTransport(req: Request, res: Response): Promise<void> {
  const { id } = idParamsSchema.parse(req.params);
  const input = updateBookingTransportSchema.parse(req.body);
  res.json({ data: await bookings.updateBookingTransportCharge(id, input, adminId(req)) });
}

export async function updateBookingDetails(req: Request, res: Response): Promise<void> {
  const { id } = idParamsSchema.parse(req.params);
  const input = updateBookingDetailsSchema.parse(req.body);
  res.json({ data: await bookings.updateBookingDetails(id, input, adminId(req)) });
}

export async function checkBookingAvailability(req: Request, res: Response): Promise<void> {
  const { id } = idParamsSchema.parse(req.params);
  res.json({ data: await bookings.checkAdminBookingAvailability(id) });
}
