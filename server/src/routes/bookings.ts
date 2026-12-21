import { Router } from "express";

import {
  cancelBookingAsGuest,
  createBooking,
  getBooking,
  quoteBooking,
  rescheduleBookingAsGuest,
} from "../controllers/bookings";
import { asyncHandler } from "../lib/async";
import { createRateLimiter } from "../middleware/rate-limit";

const router = Router();

/**
 * These are the only unauthenticated writes and enumerable reads. A booking reference is
 * a capability, so lookup is throttled to make guessing codes impractical rather than
 * merely slow; creation is throttled so one client cannot flood the hold table.
 */
const createBookingRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: "Too many booking requests. Please wait a few minutes and try again.",
});

const lookupRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 60,
  message: "Too many booking lookups. Please wait a few minutes and try again.",
});

const quoteRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 120,
  message: "Too many price checks. Please wait a few minutes and try again.",
});

// Cancellations and reschedules get their own bucket: exhausting the read lookup limit
// must not stop a customer from changing a booking.
const guestChangeRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: "Too many booking changes. Please wait a few minutes and try again.",
});

router.post("/", createBookingRateLimiter, asyncHandler(createBooking));

// Read-only estimate used while the customer fills the form. Must come before `/:code`
// so the literal path is not mistaken for a booking reference.
router.post("/quote", quoteRateLimiter, asyncHandler(quoteBooking));

// Public: the code plus the phone on the booking is the capability (P3-03).
router.post("/:code/cancel", guestChangeRateLimiter, asyncHandler(cancelBookingAsGuest));
router.post("/:code/reschedule", guestChangeRateLimiter, asyncHandler(rescheduleBookingAsGuest));

// Public: the code itself is the capability, no session required.
router.get("/:code", lookupRateLimiter, asyncHandler(getBooking));

export default router;
