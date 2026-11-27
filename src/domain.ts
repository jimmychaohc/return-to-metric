export const STATES = [
  "in-office",
  "plan-not-in-office",
  "not-in-office",
] as const;
export type Status = (typeof STATES)[number];
export const STATUS_LABELS: Record<Status, string> = {
  "not-in-office": "Not in office",
  "in-office": "In office",
  "plan-not-in-office": "Plan to not be in office",
};
export interface Policy {
  windowWeeks: number;
  droppedWeeks: number;
  expectedDays: number;
}
export const DEFAULT_POLICY: Policy = { windowWeeks: 12, droppedWeeks: 4, expectedDays: 3 };
export interface MonthRecord {
  month: number;
  days: { day: number; status: Status }[];
}
export interface YearData {
  year: number;
  months: MonthRecord[];
}
export type Attendance = Map<string, Status>;

export function isStatus(value: string): value is Status {
  return STATES.some((status) => status === value);
}
export function countsAsOffice(status: Status): boolean {
  return status === "in-office";
}
export function defaultStatus(date: Date): Status {
  return date.getDay() === 0 || date.getDay() === 6 ? "not-in-office" : "in-office";
}
export function statusForDate(date: Date, attendance: Attendance): Status {
  return attendance.get(dateKey(date)) ?? defaultStatus(date);
}
export function validatePolicy(policy: Policy): void {
  if (!Number.isSafeInteger(policy.windowWeeks) || policy.windowWeeks < 1) {
    throw new Error("Rolling window must be a positive whole number of weeks.");
  }
  if (!Number.isSafeInteger(policy.droppedWeeks) || policy.droppedWeeks < 0 || policy.droppedWeeks >= policy.windowWeeks) {
    throw new Error("Dropped weeks must be a whole number from 0 to window minus 1.");
  }
  if (!Number.isFinite(policy.expectedDays) || policy.expectedDays < 0 || policy.expectedDays > 7) {
    throw new Error("Expected office days must be between 0 and 7.");
  }
}

// Local noon keeps day arithmetic away from midnight DST transitions.
export function localDate(year: number, month: number, day: number): Date {
  const date = new Date(0);
  date.setHours(12, 0, 0, 0);
  date.setFullYear(year, month - 1, day);
  return date;
}
export function addDays(date: Date, days: number): Date {
  const result = new Date(date);
  result.setDate(result.getDate() + days);
  return result;
}
export function dateKey(date: Date): string {
  return `${String(date.getFullYear()).padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
export function weekStart(date: Date): Date {
  return addDays(date, -date.getDay());
}
export function calendarWeeks(year: number): Date[][] {
  if (!Number.isInteger(year) || year < 2 || year > 9998) {
    throw new Error("Displayed year must be between 2 and 9998 to include complete boundary weeks.");
  }
  const first = weekStart(localDate(year, 1, 1));
  const last = weekStart(localDate(year, 12, 31));
  const weeks: Date[][] = [];
  for (let start = first; start <= last; start = addDays(start, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, day) => addDays(start, day)));
  }
  return weeks;
}
export function requiredYears(weeks: Date[][], policy: Policy): number[] {
  validatePolicy(policy);
  const first = addDays(weeks[0][0], -(policy.windowWeeks - 1) * 7);
  const last = weeks[weeks.length - 1][6];
  if (!Number.isFinite(first.getTime()) || first.getFullYear() < 1 || last.getFullYear() > 9999) {
    throw new Error("This window extends outside supported calendar years (1–9999). Reduce the window or choose a later year.");
  }
  return Array.from({ length: last.getFullYear() - first.getFullYear() + 1 }, (_, index) => first.getFullYear() + index);
}
export function mergeYear(attendance: Attendance, data: YearData): void {
  const prefix = `${String(data.year).padStart(4, "0")}-`;
  for (const key of attendance.keys()) if (key.startsWith(prefix)) attendance.delete(key);
  for (const month of data.months) {
    for (const day of month.days) {
      attendance.set(dateKey(localDate(data.year, month.month, day.day)), day.status);
    }
  }
}
export function weeklyCount(week: Date[], attendance: Attendance): number {
  return week.reduce((total, date) =>
    total + Number(countsAsOffice(statusForDate(date, attendance))), 0);
}
export function rollingAverage(counts: number[], policy: Policy): number {
  validatePolicy(policy);
  if (counts.length !== policy.windowWeeks) {
    throw new Error("The calculation requires every week in the rolling window, including empty weeks.");
  }
  const retained = [...counts].sort((a, b) => a - b).slice(policy.droppedWeeks);
  return retained.reduce((sum, value) => sum + value, 0) / (policy.windowWeeks - policy.droppedWeeks);
}
export function calendarStats(weeks: Date[][], attendance: Attendance, policy: Policy): number[] {
  requiredYears(weeks, policy);
  const start = addDays(weeks[0][0], -(policy.windowWeeks - 1) * 7);
  const counts = Array.from({ length: policy.windowWeeks + weeks.length - 1 }, (_, index) => {
    const sunday = addDays(start, index * 7);
    return weeklyCount(Array.from({ length: 7 }, (_, day) => addDays(sunday, day)), attendance);
  });
  return weeks.map((_, index) => rollingAverage(counts.slice(index, index + policy.windowWeeks), policy));
}
export function statPresentation(average: number, target: number): { text: string; below: boolean } {
  return { text: average.toFixed(1), below: average < target };
}
