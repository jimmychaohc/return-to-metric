import { describe, expect, it } from "vitest";
import {
  DEFAULT_POLICY, STATES, addDays, calendarStats, calendarWeeks, countsAsOffice,
  dateKey, defaultStatus, isStatus, localDate, mergeYear, requiredYears, rollingAverage,
  statPresentation, statusForDate, validatePolicy, weeklyCount, weekStart,
} from "./domain";
import type { Attendance } from "./domain";

describe("attendance and policy", () => {
  it("validates the three states and counts white office days only", () => {
    expect(STATES).toEqual(["in-office", "plan-not-in-office", "not-in-office"]);
    expect(STATES.every(isStatus)).toBe(true);
    expect(isStatus("invalid")).toBe(false);
    expect(isStatus("plan-in-office")).toBe(false);
    expect(STATES.map(countsAsOffice)).toEqual([true, false, false]);
    const week = calendarWeeks(2026)[0];
    const attendance: Attendance = new Map([
      [dateKey(week[0]), "in-office"], [dateKey(week[1]), "not-in-office"],
      [dateKey(week[2]), "plan-not-in-office"],
    ]);
    expect(weeklyCount(week, attendance)).toBe(4);
  });
  it("defaults all historical and future weekdays to office and weekends to absent", () => {
    for (const year of [1900, 2024, 2026, 2040]) {
      const week = calendarWeeks(year)[10];
      expect(week.map(defaultStatus)).toEqual([
        "not-in-office", "in-office", "in-office", "in-office", "in-office", "in-office", "not-in-office",
      ]);
      expect(weeklyCount(week, new Map())).toBe(5);
      expect(calendarStats([week], new Map(), DEFAULT_POLICY)).toEqual([5]);
    }
  });
  it("evaluates red/orange weekday exceptions and white/orange weekend overrides", () => {
    const week = calendarWeeks(2026)[0];
    const attendance: Attendance = new Map([
      [dateKey(week[0]), "in-office"], [dateKey(week[1]), "not-in-office"],
      [dateKey(week[2]), "plan-not-in-office"], [dateKey(week[6]), "plan-not-in-office"],
    ]);
    expect(statusForDate(week[0], attendance)).toBe("in-office");
    expect(weeklyCount(week, attendance)).toBe(4);
    attendance.delete(dateKey(week[1]));
    attendance.delete(dateKey(week[0]));
    expect(weeklyCount(week, attendance)).toBe(4);
  });
  it("defaults to 12 total weeks, drops 4, and retains an editable starting target", () => {
    expect(DEFAULT_POLICY).toEqual({ windowWeeks: 12, droppedWeeks: 4, expectedDays: 3 });
  });
  it("drops the lowest weeks, never mutates counts, and divides by all retained weeks", () => {
    const counts = [7, 0, 3, 1, 5, 2, 0, 4, 3, 2, 0, 4];
    const original = [...counts];
    expect(rollingAverage(counts, DEFAULT_POLICY)).toBe(30 / 8);
    expect(counts).toEqual(original);
    expect(rollingAverage([3, 0, 0, 0], { windowWeeks: 4, droppedWeeks: 1, expectedDays: 2 })).toBe(1);
    expect(rollingAverage([2], { windowWeeks: 1, droppedWeeks: 0, expectedDays: 2 })).toBe(2);
    expect(rollingAverage(Array(12).fill(0), DEFAULT_POLICY)).toBe(0);
    expect(() => rollingAverage([3], DEFAULT_POLICY)).toThrow("every week");
  });
  it("validates window, dropped weeks, and finite targets", () => {
    for (const policy of [
      { windowWeeks: 0 }, { windowWeeks: 1.5 }, { windowWeeks: Infinity },
      { droppedWeeks: -1 }, { droppedWeeks: 12 }, { droppedWeeks: 1.5 },
      { expectedDays: NaN }, { expectedDays: Infinity }, { expectedDays: -1 }, { expectedDays: 8 },
    ]) expect(() => validatePolicy({ ...DEFAULT_POLICY, ...policy })).toThrow();
    expect(() => validatePolicy({ windowWeeks: 1, droppedWeeks: 0, expectedDays: 0 })).not.toThrow();
    expect(() => validatePolicy({ windowWeeks: 20, droppedWeeks: 19, expectedDays: 7 })).not.toThrow();
  });
  it("rounds only the display, and leaves equality uncolored", () => {
    expect(statPresentation(3, 3)).toEqual({ text: "3.0", below: false });
    expect(statPresentation(2.99, 3)).toEqual({ text: "3.0", below: true });
    expect(statPresentation(3.01, 3)).toEqual({ text: "3.0", below: false });
    expect(statPresentation(3.75, 3)).toEqual({ text: "3.8", below: false });
  });
});

describe("local calendar boundaries", () => {
  it("includes complete Sunday-Saturday weeks across years and month starts", () => {
    const weeks = calendarWeeks(2026);
    expect(dateKey(weeks[0][0])).toBe("2025-12-28");
    expect(dateKey(weeks.at(-1)![6])).toBe("2027-01-02");
    for (const week of weeks) {
      expect(week.map((date) => date.getDay())).toEqual([0, 1, 2, 3, 4, 5, 6]);
      expect(week.length).toBe(7);
    }
    expect(weeks.flat().filter((date) => date.getFullYear() === 2026 && date.getDate() === 1)).toHaveLength(12);
    expect(calendarWeeks(2024).flat().filter((date) => date.getFullYear() === 2024)).toHaveLength(366);
  });
  it("loads every year required by the window, including multi-year windows", () => {
    expect(requiredYears(calendarWeeks(2026), DEFAULT_POLICY)).toEqual([2025, 2026, 2027]);
    expect(requiredYears(calendarWeeks(2026), { ...DEFAULT_POLICY, windowWeeks: 110 })).toEqual([2023, 2024, 2025, 2026, 2027]);
    expect(() => requiredYears(calendarWeeks(2), { ...DEFAULT_POLICY, windowWeeks: 200 })).toThrow("supported");
  });
  it("includes its own week and only 11 preceding weeks; excludes the 13th and the future", () => {
    const week = calendarWeeks(2026)[0];
    const attendance: Attendance = new Map();
    for (let offset = 0; offset < 12; offset++) {
      for (let day = 1; day <= 5; day++) {
        attendance.set(dateKey(addDays(week[0], -offset * 7 + day)), "not-in-office");
      }
      attendance.set(dateKey(addDays(week[0], -offset * 7)), "in-office");
    }
    const baseline = calendarStats([week], attendance, DEFAULT_POLICY)[0];
    expect(baseline).toBe(1);
    for (let day = 0; day < 7; day++) {
      attendance.set(dateKey(addDays(week[0], -12 * 7 + day)), "in-office");
      attendance.set(dateKey(addDays(week[0], 7 + day)), "in-office");
    }
    expect(calendarStats([week], attendance, DEFAULT_POLICY)[0]).toBe(baseline);
    attendance.set(dateKey(addDays(week[0], 1)), "in-office");
    expect(calendarStats([week], attendance, DEFAULT_POLICY)[0]).toBe(9 / 8);
  });
  it("counts defaults and explicit exceptions across loaded and missing crossing years", () => {
    const week = calendarWeeks(2026)[0];
    const attendance: Attendance = new Map();
    mergeYear(attendance, { year: 2025, months: [{ month: 12, days: [
      { day: 28, status: "in-office" }, { day: 29, status: "not-in-office" },
    ] }] });
    mergeYear(attendance, { year: 2026, months: [{ month: 1, days: [
      { day: 1, status: "plan-not-in-office" },
    ] }] });
    expect(weeklyCount(week, attendance)).toBe(4);
    expect(calendarStats([week], attendance, { windowWeeks: 2, droppedWeeks: 0, expectedDays: 3 })).toEqual([4.5]);
    expect(calendarStats([week], attendance, DEFAULT_POLICY)).toEqual([5]);
  });
  it("uses local calendar arithmetic through leap days, DST, and small years", () => {
    expect(dateKey(addDays(localDate(2024, 2, 28), 1))).toBe("2024-02-29");
    expect(dateKey(addDays(localDate(2026, 3, 7), 2))).toBe("2026-03-09");
    expect(dateKey(addDays(localDate(2026, 10, 31), 2))).toBe("2026-11-02");
    expect(dateKey(localDate(26, 1, 1))).toBe("0026-01-01");
    expect(weekStart(localDate(2026, 3, 9)).getDay()).toBe(0);
  });
  it("replaces a loaded year while preserving other years", () => {
    const attendance: Attendance = new Map([["2025-12-31", "in-office"], ["2026-01-01", "in-office"]]);
    mergeYear(attendance, { year: 2026, months: [{ month: 2, days: [{ day: 3, status: "not-in-office" }] }] });
    expect([...attendance]).toEqual([["2025-12-31", "in-office"], ["2026-02-03", "not-in-office"]]);
  });
});
