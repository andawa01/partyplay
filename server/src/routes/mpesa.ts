import { Router } from "express";

import { callback } from "../controllers/mpesa";
import { asyncHandler } from "../lib/async";
import { createRateLimiter } from "../middleware/rate-limit";

const router = Router();

/** The callback is public but token-protected; throttle automated guessing anyway. */
const callbackRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 120,
  message: "Too many M-Pesa callbacks. Try again in a few minutes.",
});

router.post("/mpesa/callback", callbackRateLimiter, asyncHandler(callback));

export default router;
