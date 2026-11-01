import { describe, expect, it } from "vitest";
import { DEFAULT_POLICY, dateKey, localDate, requiredYears } from "./domain";
import {
  HEADER_HEIGHT, OVERSCAN_WEEKS, ROW_HEIGHT, anchoredScrollTop, centeredWindow,
  planShift, viewingYear, visibleWeekCount, windowSize, windowWeeks,
} from "./viewport";

describe("bounded infinite week window", () => {
  it("starts centered on today's Sunday with complete contiguous weeks", () => {
    const window = centeredWindow(localDate(2026, 10, 31), 500);
    const weeks = windowWeeks(window);
    expect(dateKey(weeks[OVERSCAN_WEEKS][0])).toBe("2026-10-25");
    expect(weeks.length).toBe(windowSize(500));
    for (const week of weeks) expect(week.map((day) => day.getDay())).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(new Set(weeks.flat().map(dateKey)).size).toBe(weeks.length * 7);
  });
  it("updates the viewing year from the Sunday of the top visible week, not January 1", () => {
    const window = { start: localDate(2025, 12, 28), count: 64 };
    expect(viewingYear(window, 0)).toBe(2025);
    expect(viewingYear(window, ROW_HEIGHT - 0.1)).toBe(2025);
    expect(viewingYear(window, ROW_HEIGHT)).toBe(2026);
    expect(viewingYear(window, -1)).toBe(2025);
  });
  it("preserves the exact visible Sunday and fractional offset while moving in both directions", () => {
    let window = centeredWindow(localDate(2026, 1, 4), 500);
    for (const scrollTop of [50 * ROW_HEIGHT + 13.5, 2 * ROW_HEIGHT + 4.25]) {
      const oldKey = dateKey(windowWeeks(window)[Math.floor(scrollTop / ROW_HEIGHT)][0]);
      const shift = planShift(window, scrollTop, 500)!;
      expect(shift).not.toBeNull();
      const anchored = anchoredScrollTop(scrollTop, shift.deltaWeeks);
      expect(dateKey(windowWeeks(shift.window)[Math.floor(anchored / ROW_HEIGHT)][0])).toBe(oldKey);
      expect(anchored % ROW_HEIGHT).toBe(scrollTop % ROW_HEIGHT);
      expect(shift.window.count).toBe(windowSize(500));
      window = shift.window;
    }
  });
  it("keeps DOM-sized window bounded after hundreds of forward/backward shifts", () => {
    let window = centeredWindow(localDate(2026, 1, 1), 600);
    for (const index of Array.from({ length: 400 }, (_, index) => index)) {
      const scrollTop = (index < 200 ? 52 : 1) * ROW_HEIGHT;
      const shift = planShift(window, scrollTop, 600)!;
      expect(shift.window.count).toBe(64);
      expect(anchoredScrollTop(scrollTop, shift.deltaWeeks)).toBe(24 * ROW_HEIGHT);
      window = shift.window;
    }
  });
  it("does not recenter in the middle and resizes without losing the visible week", () => {
    const window = centeredWindow(localDate(2026, 1, 1), 500);
    expect(planShift(window, 24 * ROW_HEIGHT, 500)).toBeNull();
    const resized = planShift(window, 24 * ROW_HEIGHT + 11, 2400)!;
    expect(resized.window.count).toBe(visibleWeekCount(2400) + 48);
    expect(resized.deltaWeeks).toBe(0);
    expect(anchoredScrollTop(24 * ROW_HEIGHT + 11, resized.deltaWeeks)).toBe(24 * ROW_HEIGHT + 11);
    const shrunk = planShift(resized.window, 24 * ROW_HEIGHT + 11, 300)!;
    expect(shrunk.window.count).toBe(64);
    expect(shrunk.deltaWeeks).toBe(0);
  });
  it("loads all crossing-year history for newly rendered weeks, including long policies", () => {
    const window = { start: localDate(2025, 12, 28), count: 64 };
    expect(requiredYears(windowWeeks(window), DEFAULT_POLICY)).toEqual([2025, 2026, 2027]);
    expect(requiredYears(windowWeeks(window), { ...DEFAULT_POLICY, windowWeeks: 110 })).toEqual([2023, 2024, 2025, 2026, 2027]);
  });
  it("uses a positive visible count even before layout and grows only with viewport size", () => {
    expect(visibleWeekCount(0)).toBe(1);
    expect(visibleWeekCount(HEADER_HEIGHT)).toBe(1);
    expect(windowSize(0)).toBe(64);
    expect(windowSize(10000)).toBe(visibleWeekCount(10000) + 48);
  });
});
