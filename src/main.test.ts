// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_POLICY } from "./domain";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), close: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: mocks.close }),
}));

async function launch(failBootstrap = false) {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {}, configurable: true });
  mocks.close.mockReset().mockResolvedValue(() => undefined);
  mocks.invoke.mockReset();
  mocks.invoke.mockImplementation(async (command: string, args?: { years: number[] }) => {
    if (command === "bootstrap") {
      if (failBootstrap) throw new Error("Invalid settings.json; file not changed");
      return { directory: "/test/attendance-data", policy: { ...DEFAULT_POLICY } };
    }
    if (command === "load_years") return args!.years.map((year) => ({ year, months: [] }));
    return undefined;
  });
  await import("./main");
  await vi.waitFor(() => expect(document.getElementById("save-state")!.textContent).toBe(failBootstrap ? "Needs attention" : "All changes saved"));
}
afterEach(() => {
  document.body.innerHTML = "";
  Reflect.deleteProperty(window, "__TAURI_INTERNALS__");
});

describe("calendar interface", () => {
  it("renders complete weeks, sticky weekday headings, month labels, and target warnings", async () => {
    await launch();
    expect([...document.querySelectorAll("thead th")].slice(1, 8).map((th) => th.textContent)).toEqual([
      "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
    ]);
    const rows = [...document.querySelectorAll("tbody tr")];
    expect(rows.length).toBeGreaterThanOrEqual(52);
    for (const row of rows) {
      expect(row.querySelectorAll(".date-cell")).toHaveLength(7);
      const containsFirst = [...row.querySelectorAll(".date-cell")].some((cell) => cell.textContent === "1");
      expect(Boolean(row.querySelector(".month-gutter")!.textContent)).toBe(containsFirst);
      expect(row.querySelector(".weekly-stat")!.textContent).toBe("0.0");
      expect(row.querySelector(".weekly-stat")!.classList.contains("below-target")).toBe(true);
    }
    expect(document.querySelector('[aria-current="date"]')).not.toBeNull();
  });
  it("supports keyboard-native button toggles, preserves focus, and cycles four clicks", async () => {
    await launch();
    const key = document.querySelector<HTMLButtonElement>(".date-cell")!.dataset.date!;
    for (const status of ["in-office", "plan-in-office", "plan-not-in-office", "not-in-office"]) {
      const button = document.querySelector<HTMLButtonElement>(`[data-date="${key}"]`)!;
      button.focus();
      button.click();
      await vi.waitFor(() => expect(document.querySelector(`[data-date="${key}"]`)!.classList.contains(status)).toBe(true));
      expect((document.activeElement as HTMLButtonElement).dataset.date).toBe(key);
    }
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "set_day")).toHaveLength(4);
  });
  it("recalculates on policy changes and leaves equal-target cells uncolored", async () => {
    await launch();
    const target = document.getElementById("target") as HTMLInputElement;
    target.value = "0";
    document.getElementById("policy-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("save_policy", { policy: { ...DEFAULT_POLICY, expectedDays: 0 } }));
    await vi.waitFor(() => expect(document.querySelectorAll(".weekly-stat.below-target")).toHaveLength(0));
  });
  it("navigates years only after loading their history", async () => {
    await launch();
    const initial = Number(document.getElementById("year-title")!.textContent);
    document.getElementById("next")!.click();
    await vi.waitFor(() => expect(document.getElementById("year-title")!.textContent).toBe(String(initial + 1)));
    document.getElementById("previous")!.click();
    await vi.waitFor(() => expect(document.getElementById("year-title")!.textContent).toBe(String(initial)));
  });
  it("surfaces failed saves and does not recolor the date", async () => {
    await launch();
    mocks.invoke.mockRejectedValueOnce(new Error("Could not write /test/2026.json: permission denied"));
    document.querySelector<HTMLButtonElement>(".date-cell")!.click();
    await vi.waitFor(() => expect(document.getElementById("error")!.hidden).toBe(false));
    expect(document.getElementById("error-text")!.textContent).toContain("permission denied");
    expect(document.querySelector(".date-cell")!.classList.contains("not-in-office")).toBe(true);
    expect(document.getElementById("save-state")!.textContent).toBe("Needs attention");
  });
  it("prevents window close while rapid changes are pending, but permits close after saving", async () => {
    await launch();
    let release!: () => void;
    mocks.invoke.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    document.querySelector<HTMLButtonElement>(".date-cell")!.click();
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    const handler = mocks.close.mock.calls[0][0];
    const event = { preventDefault: vi.fn() };
    handler(event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(document.getElementById("error-text")!.textContent).toContain("still saving");
    release();
    await vi.waitFor(() => expect(document.querySelector(".date-cell")!.classList.contains("in-office")).toBe(true));
    const completedEvent = { preventDefault: vi.fn() };
    handler(completedEvent);
    expect(completedEvent.preventDefault).not.toHaveBeenCalled();
  });
  it("keeps a failed startup visibly blocked without a fabricated empty calendar", async () => {
    await launch(true);
    expect(document.getElementById("error-text")!.textContent).toContain("settings.json");
    expect(document.querySelectorAll(".date-cell")).toHaveLength(0);
    expect((document.getElementById("apply") as HTMLButtonElement).disabled).toBe(true);
    expect(document.getElementById("retry")!.hidden).toBe(false);
  });
});
