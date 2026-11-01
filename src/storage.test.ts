import { describe, expect, it, vi } from "vitest";
import { DEFAULT_POLICY, localDate } from "./domain";
import { CalendarStore } from "./storage";
import type { Backend } from "./storage";

function fixture() {
  const backend: Backend = {
    bootstrap: vi.fn(async () => ({ directory: "/writable/app", policy: { ...DEFAULT_POLICY } })),
    loadYears: vi.fn(async (years: number[]) => years.map((year) => ({ year, months: [] }))),
    setDay: vi.fn(async () => undefined),
    savePolicy: vi.fn(async () => undefined),
  };
  return { backend, store: new CalendarStore(backend) };
}

describe("serialized native persistence bridge", () => {
  it("initializes and requests all missing years, preserving cached years", async () => {
    const { backend, store } = fixture();
    await store.initialize();
    await store.ensureYears([2025, 2026, 2027]);
    await store.ensureYears([2026, 2027, 2028]);
    expect(store.directory).toBe("/writable/app");
    expect(backend.loadYears).toHaveBeenNthCalledWith(1, [2025, 2026, 2027]);
    expect(backend.loadYears).toHaveBeenNthCalledWith(2, [2028]);
  });
  it("serializes rapid toggles of the same date without losing the cycle", async () => {
    const { backend, store } = fixture();
    await store.ensureYears([2026]);
    const writes: string[] = [];
    let active = 0;
    backend.setDay = vi.fn(async (_year, _month, _day, status) => {
      expect(active++).toBe(0);
      await new Promise((resolve) => setTimeout(resolve, 2));
      writes.push(status);
      active--;
    });
    await Promise.all(Array.from({ length: 4 }, () => store.toggle(localDate(2026, 1, 1))));
    expect(writes).toEqual(["in-office", "plan-in-office", "plan-not-in-office", "not-in-office"]);
    expect(store.attendance.size).toBe(0);
  });
  it("does not show an unacknowledged change, and a rejected save does not poison subsequent saves", async () => {
    const { backend, store } = fixture();
    await store.ensureYears([2026]);
    let release!: () => void;
    backend.setDay = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
    const pending = store.toggle(localDate(2026, 1, 1));
    await vi.waitFor(() => expect(backend.setDay).toHaveBeenCalledOnce());
    expect(store.attendance.size).toBe(0);
    release();
    await pending;
    backend.setDay = vi.fn(async () => { throw new Error("permission denied"); });
    await expect(store.toggle(localDate(2026, 1, 1))).rejects.toThrow("permission denied");
    expect(store.attendance.get("2026-01-01")).toBe("in-office");
    backend.setDay = vi.fn(async () => undefined);
    await store.toggle(localDate(2026, 1, 1));
    expect(store.attendance.get("2026-01-01")).toBe("plan-in-office");
  });
  it("never enables edits for failed loads and can retry a load", async () => {
    const { backend, store } = fixture();
    backend.loadYears = vi.fn(async () => { throw new Error("Malformed 2026.json"); });
    await expect(store.ensureYears([2026])).rejects.toThrow("Malformed");
    await expect(store.toggle(localDate(2026, 1, 1))).rejects.toThrow("not loaded");
    expect(backend.setDay).not.toHaveBeenCalled();
    backend.loadYears = vi.fn(async () => [{ year: 2026, months: [] }]);
    await store.ensureYears([2026]);
    await store.toggle(localDate(2026, 1, 1));
    expect(backend.setDay).toHaveBeenCalledOnce();
  });
  it("loads newly needed years before committing a policy and keeps old policy on either failure", async () => {
    const { backend, store } = fixture();
    const policy = { windowWeeks: 110, droppedWeeks: 10, expectedDays: 2.5 };
    backend.loadYears = vi.fn(async () => { throw new Error("corrupt history"); });
    await expect(store.setPolicy(policy, [2023])).rejects.toThrow("corrupt");
    expect(backend.savePolicy).not.toHaveBeenCalled();
    expect(store.policy).toEqual(DEFAULT_POLICY);
    backend.loadYears = vi.fn(async () => [{ year: 2023, months: [] }]);
    backend.savePolicy = vi.fn(async () => { throw new Error("read-only directory"); });
    await expect(store.setPolicy(policy, [2023])).rejects.toThrow("read-only");
    expect(store.policy).toEqual(DEFAULT_POLICY);
    backend.savePolicy = vi.fn(async () => undefined);
    await store.setPolicy(policy, [2023]);
    expect(store.policy).toEqual(policy);
  });
  it("keeps queued changes when scrolling their weeks out of the rendered window and back", async () => {
    const { backend, store } = fixture();
    await store.ensureYears([2026]);
    let release!: () => void;
    backend.setDay = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
    const save = store.toggle(localDate(2026, 12, 31));
    const navigation = store.ensureYears([2027, 2028]);
    await vi.waitFor(() => expect(backend.setDay).toHaveBeenCalledOnce());
    expect(backend.loadYears).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([save, navigation]);
    await store.ensureYears([2026, 2027]);
    expect(store.attendance.get("2026-12-31")).toBe("in-office");
    expect(backend.loadYears).toHaveBeenCalledTimes(2);
    backend.setDay = vi.fn(async () => undefined);
    await store.toggle(localDate(2026, 12, 31));
    expect(store.attendance.get("2026-12-31")).toBe("plan-in-office");
  });
});
