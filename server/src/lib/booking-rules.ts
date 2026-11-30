import { formatCalendarDate, nairobiHour, todayInNairobi } from "./dates";

/**
 * Lead-time rules (P3-01). Rentals are whole calendar days, so both settings resolve to an
 * earliest bookable date rather than an instant: a 24-hour notice closes today, and a
 * same-day cutoff hour also closes tomorrow once that hour has passed in Nairobi.
 *
 * Both settings are opt-in: 0 notice and a null cutoff mean the earliest date is today.
 */
export type BookingRuleSettings = {
  minNoticeHours: number;
  sameDayCutoffHour: number | null;
};

const MS_PER_DAY = 86_400_000;

export function earliestBookableDate(settings: BookingRuleSettings, now: Date = new Date()): Date {
  const today = todayInNairobi(now);
  const noticeDays = Math.ceil(Math.max(0, settings.minNoticeHours) / 24);
  let earliest = new Date(today.getTime() + noticeDays * MS_PER_DAY);

  const cutoff = settings.sameDayCutoffHour;
  if (cutoff !== null && nairobiHour(now) >= cutoff) {
    // After the cutoff the business cannot prepare today's or tomorrow's hire.
    const afterTomorrow = new Date(today.getTime() + 2 * MS_PER_DAY);
    if (afterTomorrow.getTime() > earliest.getTime()) {
      earliest = afterTomorrow;
    }
  }

  return earliest;
}

/** Null when the date is bookable; otherwise a customer-safe message naming the first day. */
export function leadTimeProblem(
  startDate: Date,
  settings: BookingRuleSettings | null,
  now: Date = new Date(),
): string | null {
  if (!settings) {
    return null;
  }

  const earliest = earliestBookableDate(settings, now);
  if (startDate.getTime() < earliest.getTime()) {
    return `The earliest bookable start date is ${formatCalendarDate(earliest)}. Please pick a later date.`;
  }

  return null;
}
