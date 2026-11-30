import { z } from "zod";

const calendarDate = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a calendar date as YYYY-MM-DD");

/** Whole-day closures. The service checks that the range is not inverted. */
export const createClosureSchema = z.object({
  startDate: calendarDate,
  endDate: calendarDate,
  reason: z.string().trim().min(1, "Give the closure a reason").max(200),
});

export type CreateClosureInput = z.infer<typeof createClosureSchema>;
