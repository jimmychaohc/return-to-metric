import { describe, expect, it, vi } from "vitest";
import { DEFAULT_POLICY, defaultStatus, localDate, statusForDate } from "./domain";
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
  it("serializes rapidly requested states of the same date in their captured order", async () => {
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
    await Promise.all((["plan-not-in-office", "not-in-office", "in-office"] as const)
      .map((status) => store.setStatus(localDate(2026, 1, 1), status)));
    expect(writes).toEqual(["plan-not-in-office", "not-in-office", "in-office"]);
    expect(store.attendance.size).toBe(0);
  });
  it("does not show an unacknowledged change, and a rejected save does not poison subsequent saves", async () => {
    const { backend, store } = fixture();
    await store.ensureYears([2026]);
    let release!: () => void;
    backend.setDay = vi.fn(() => new Promise<void>((resolve) => { release = resolve; }));
    const pending = store.setStatus(localDate(2026, 1, 1), "not-in-office");
    await vi.waitFor(() => expect(backend.setDay).toHaveBeenCalledOnce());
    expect(store.attendance.size).toBe(0);
    release();
    await pending;
    backend.setDay = vi.fn(async () => { throw new Error("permission denied"); });
    await expect(store.setStatus(localDate(2026, 1, 1), "plan-not-in-office")).rejects.toThrow("permission denied");
    expect(store.attendance.get("2026-01-01")).toBe("not-in-office");
    backend.setDay = vi.fn(async () => undefined);
    await store.setStatus(localDate(2026, 1, 1), "plan-not-in-office");
    expect(store.attendance.get("2026-01-01")).toBe("plan-not-in-office");
  });
  it("never enables edits for failed loads and can retry a load", async () => {
    const { backend, store } = fixture();
    backend.loadYears = vi.fn(async () => { throw new Error("Malformed 2026.json"); });
    await expect(store.ensureYears([2026])).rejects.toThrow("Malformed");
    await expect(store.setStatus(localDate(2026, 1, 1), "in-office")).rejects.toThrow("not loaded");
    expect(backend.setDay).not.toHaveBeenCalled();
    backend.loadYears = vi.fn(async () => [{ year: 2026, months: [] }]);
    await store.ensureYears([2026]);
    await store.setStatus(localDate(2026, 1, 1), "not-in-office");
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
    const save = store.setStatus(localDate(2026, 12, 31), "not-in-office");
    const navigation = store.ensureYears([2027, 2028]);
    await vi.waitFor(() => expect(backend.setDay).toHaveBeenCalledOnce());
    expect(backend.loadYears).toHaveBeenCalledTimes(1);
    release();
    await Promise.all([save, navigation]);
    await store.ensureYears([2026, 2027]);
    expect(store.attendance.get("2026-12-31")).toBe("not-in-office");
    expect(backend.loadYears).toHaveBeenCalledTimes(2);
    backend.setDay = vi.fn(async () => undefined);
    await store.setStatus(localDate(2026, 12, 31), "plan-not-in-office");
    expect(store.attendance.get("2026-12-31")).toBe("plan-not-in-office");
  });
  it("does not write repeated states and reset deletes exceptions for weekday and weekend defaults", async () => {
    const { backend, store } = fixture();
    await store.ensureYears([2026]);
    for (const date of [localDate(2026, 1, 1), localDate(2026, 1, 3)]) {
      const before = vi.mocked(backend.setDay).mock.calls.length;
      await store.setStatus(date, defaultStatus(date));
      expect(backend.setDay).toHaveBeenCalledTimes(before);
      await Promise.all(Array.from({ length: 8 }, () => store.setStatus(date, "plan-not-in-office")));
      expect(backend.setDay).toHaveBeenCalledTimes(before + 1);
      expect(statusForDate(date, store.attendance)).toBe("plan-not-in-office");
      await store.setStatus(date, defaultStatus(date));
      await store.setStatus(date, defaultStatus(date));
      expect(backend.setDay).toHaveBeenCalledTimes(before + 2);
      expect(store.attendance.size).toBe(0);
    }
  });
  it.each([localDate(2026, 1, 1), localDate(2026, 1, 3)])("toggles each selection back to the date default without writing unchanged defaults (%s)", async (date) => {
    const { backend, store } = fixture();
    await store.ensureYears([2026]);
    for (const selected of ["in-office", "plan-not-in-office", "not-in-office"] as const) {
      vi.mocked(backend.setDay).mockClear();
      await store.setStatus(date, selected, true);
      expect(statusForDate(date, store.attendance)).toBe(selected);
      await store.setStatus(date, selected, true);
      expect(statusForDate(date, store.attendance)).toBe(defaultStatus(date));
      expect(store.attendance.size).toBe(0);
      expect(vi.mocked(backend.setDay).mock.calls.map((call) => call[3]))
        .toEqual(selected === defaultStatus(date) ? [] : [selected, defaultStatus(date)]);
    }
  });
  it("evaluates rapid toggles and changed selections inside the queue after acknowledged writes", async () => {
    const { backend, store } = fixture();
    const date = localDate(2026, 1, 1);
    await store.ensureYears([2026]);
    let release!: () => void;
    vi.mocked(backend.setDay).mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    const saves = [
      store.setStatus(date, "plan-not-in-office", true),
      store.setStatus(date, "plan-not-in-office", true),
      store.setStatus(date, "not-in-office", true),
      store.setStatus(date, "plan-not-in-office", true),
      store.setStatus(date, "plan-not-in-office", true),
    ];
    await vi.waitFor(() => expect(backend.setDay).toHaveBeenCalledOnce());
    expect(store.attendance.size).toBe(0);
    release();
    await Promise.all(saves);
    expect(vi.mocked(backend.setDay).mock.calls.map((call) => call[3])).toEqual([
      "plan-not-in-office", "in-office", "not-in-office", "plan-not-in-office", "in-office",
    ]);
    expect(store.attendance.size).toBe(0);
  });
  it("keeps a failed toggle unapplied and computes a later reset from the last acknowledged state", async () => {
    const { backend, store } = fixture();
    const date = localDate(2026, 1, 1);
    await store.ensureYears([2026]);
    await store.setStatus(date, "plan-not-in-office", true);
    vi.mocked(backend.setDay).mockRejectedValueOnce(new Error("disk full"));
    await expect(store.setStatus(date, "plan-not-in-office", true)).rejects.toThrow("disk full");
    expect(statusForDate(date, store.attendance)).toBe("plan-not-in-office");
    await store.setStatus(date, "plan-not-in-office", true);
    expect(store.attendance.size).toBe(0);
  });
});
