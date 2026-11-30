import { describe, expect, it } from "vitest";

import { earliestBookableDate, leadTimeProblem } from "./booking-rules";
import { parseCalendarDate } from "./dates";

const MS_PER_DAY = 86_400_000;
const middayInNairobi = new Date("2026-12-01T09:00:00.000Z"); // 12:00 EAT on 1 Dec
const eveningInNairobi = new Date("2026-12-01T16:00:00.000Z"); // 19:00 EAT on 1 Dec

describe("lead time rules (fixed clock)", () => {
  it("books today when both rules are off", () => {
    const earliest = earliestBookableDate(
      { minNoticeHours: 0, sameDayCutoffHour: null },
      middayInNairobi,
    );
    expect(earliest.toISOString()).toBe("2026-12-01T00:00:00.000Z");
  });

  it("turns 24 hours of notice into tomorrow", () => {
    const earliest = earliestBookableDate(
      { minNoticeHours: 24, sameDayCutoffHour: null },
      middayInNairobi,
    );
    expect(earliest.toISOString()).toBe("2026-12-02T00:00:00.000Z");
  });

  it("rounds notice up to whole days", () => {
    const earliest = earliestBookableDate(
      { minNoticeHours: 25, sameDayCutoffHour: null },
      middayInNairobi,
    );
    expect(earliest.toISOString()).toBe("2026-12-03T00:00:00.000Z");
  });

  it("closes today and tomorrow after the Nairobi cutoff hour", () => {
    const before = earliestBookableDate(
      { minNoticeHours: 0, sameDayCutoffHour: 18 },
      middayInNairobi,
    );
    const after = earliestBookableDate(
      { minNoticeHours: 0, sameDayCutoffHour: 18 },
      eveningInNairobi,
    );

    expect(before.toISOString()).toBe("2026-12-01T00:00:00.000Z");
    expect(after.toISOString()).toBe("2026-12-03T00:00:00.000Z");
  });

  it("rejects a date inside the notice window with the first bookable date", () => {
    const settings = { minNoticeHours: 24, sameDayCutoffHour: null };

    expect(leadTimeProblem(parseCalendarDate("2026-12-01"), settings, middayInNairobi)).toContain(
      "2026-12-02",
    );
    expect(leadTimeProblem(parseCalendarDate("2026-12-02"), settings, middayInNairobi)).toBeNull();
  });

  it("does nothing when settings are missing", () => {
    expect(leadTimeProblem(parseCalendarDate("2026-12-01"), null, middayInNairobi)).toBeNull();
  });
});

describe("bookable date arithmetic", () => {
  it("keeps dates at UTC midnight", () => {
    const earliest = earliestBookableDate(
      { minNoticeHours: 24, sameDayCutoffHour: null },
      middayInNairobi,
    );
    expect(earliest.getTime() % MS_PER_DAY).toBe(0);
  });
});
