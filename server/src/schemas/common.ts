import { z } from "zod";

import { normalizeKenyanPhone } from "../lib/phone";

/**
 * Accepts the forms a Kenyan customer actually types and stores the local 10-digit
 * form. The message is deliberately explicit because the previous rule rejected +254.
 */
export const PHONE_ERROR = "Enter a Kenyan phone number as 07…, 01… or +254…";

export const phoneSchema = z
  .string()
  .trim()
  .max(24, PHONE_ERROR)
  .transform((value, ctx) => {
    const normalized = normalizeKenyanPhone(value);
    if (!normalized) {
      ctx.addIssue({ code: "custom", message: PHONE_ERROR });
      return z.NEVER;
    }
    return normalized;
  });

/** Trim and normalise email addresses before they reach a unique database column. */
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, "Email is too long")
  .pipe(z.email("Enter a valid email address"));

/** Slugs are kebab-case and are the public identifier for every catalogue resource. */
export const slugSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "slug must be kebab-case");

export const imagePublicIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9/_-]*$/, "Invalid image reference");

export const slugParamsSchema = z.object({ slug: slugSchema });

/**
 * Opaque client-generated key for a write that must be safe to retry. Allowed characters
 * cover UUIDs, ULIDs and base64url values without accepting arbitrary header content.
 */
export const idempotencyKeySchema = z
  .string()
  .trim()
  .min(8, "Idempotency-Key must be at least 8 characters")
  .max(128, "Idempotency-Key must be at most 128 characters")
  .regex(/^[A-Za-z0-9._~:-]+$/, "Idempotency-Key contains unsupported characters");

/** Admin routes address rows by id, the same way the database does. */
export const idParamsSchema = z.object({ id: z.string().min(1).max(64) });
