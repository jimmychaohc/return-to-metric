import { invoke } from "@tauri-apps/api/core";
import { DEFAULT_POLICY, dateKey, defaultStatus, mergeYear, statusForDate, validatePolicy } from "./domain";
import type { Attendance, Policy, Status, YearData } from "./domain";

export interface Bootstrap { directory: string; policy: Policy; isIos?: boolean }
export interface Backend {
  bootstrap(): Promise<Bootstrap>;
  loadYears(years: number[]): Promise<YearData[]>;
  setDay(year: number, month: number, day: number, status: Status): Promise<void>;
  savePolicy(policy: Policy): Promise<void>;
}
export const nativeBackend: Backend = {
  bootstrap: () => invoke<Bootstrap>("bootstrap"),
  loadYears: (years) => invoke<YearData[]>("load_years", { years }),
  setDay: (year, month, day, status) => invoke("set_day", { year, month, day, status }),
  savePolicy: (policy) => invoke("save_policy", { policy }),
};
export class CalendarStore {
  readonly attendance: Attendance = new Map();
  policy: Policy = { ...DEFAULT_POLICY };
  directory = "";
  isIos = false;
  private loadedYears = new Set<number>();
  private queue: Promise<void> = Promise.resolve();

  constructor(private backend: Backend) {}
  async initialize(): Promise<void> {
    const result = await this.backend.bootstrap();
    validatePolicy(result.policy);
    this.directory = result.directory;
    this.isIos = result.isIos === true;
    this.policy = result.policy;
  }
  // Reads and writes share one queue. Rejections reach the caller without poisoning later operations.
  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }
  ensureYears(years: number[]): Promise<void> {
    return this.serialize(async () => {
      const missing = years.filter((year) => !this.loadedYears.has(year));
      if (!missing.length) return;
      const data = await this.backend.loadYears(missing);
      for (const year of data) {
        mergeYear(this.attendance, year);
        this.loadedYears.add(year.year);
      }
    });
  }
  setStatus(date: Date, status: Status, toggleToDefault = false): Promise<void> {
    return this.serialize(async () => {
      if (!this.loadedYears.has(date.getFullYear())) throw new Error("This year's data has not loaded; retry loading before editing.");
      const key = dateKey(date);
      const current = statusForDate(date, this.attendance);
      const next = toggleToDefault && current === status ? defaultStatus(date) : status;
      if (current === next) return;
      await this.backend.setDay(date.getFullYear(), date.getMonth() + 1, date.getDate(), next);
      if (next === defaultStatus(date)) this.attendance.delete(key);
      else this.attendance.set(key, next);
    });
  }
  setPolicy(policy: Policy, neededYears: number[]): Promise<void> {
    validatePolicy(policy);
    return this.serialize(async () => {
      const missing = neededYears.filter((year) => !this.loadedYears.has(year));
      const data = missing.length ? await this.backend.loadYears(missing) : [];
      await this.backend.savePolicy(policy);
      for (const year of data) {
        mergeYear(this.attendance, year);
        this.loadedYears.add(year.year);
      }
      this.policy = { ...policy };
    });
  }
}
