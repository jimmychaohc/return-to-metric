// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_POLICY, weekStart } from "./domain";
import { ROW_HEIGHT } from "./viewport";

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), close: vi.fn() }));
let resize: () => void;
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: mocks.close }),
}));

async function launch(failBootstrap = false) {
  vi.resetModules();
  document.body.innerHTML = '<div id="app"></div>';
  Object.defineProperty(window, "__TAURI_INTERNALS__", { value: {}, configurable: true });
  mocks.close.mockReset().mockResolvedValue(() => undefined);
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resize = callback; }
    observe() {}
    disconnect() {}
  });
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
  vi.unstubAllGlobals();
});

describe("calendar interface", () => {
  it("renders complete weeks, sticky weekday headings, month labels, and target warnings", async () => {
    await launch();
    expect([...document.querySelectorAll("thead th")].slice(1, 8).map((th) => th.textContent)).toEqual([
      "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
    ]);
    const rows = [...document.querySelectorAll("tbody tr")];
    expect(rows.length).toBe(64);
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
  it("updates the heading on scroll, keeps a bounded window, and returns to Today", async () => {
    await launch();
    const scroll = document.getElementById("calendar-scroll")!;
    for (let step = 0; step < 4; step++) {
      scroll.scrollTop = 52 * ROW_HEIGHT + 9;
      scroll.dispatchEvent(new Event("scroll"));
      await vi.waitFor(() => expect(scroll.scrollTop).toBe(24 * ROW_HEIGHT + 9));
      expect(document.querySelectorAll("tbody tr")).toHaveLength(64);
    }
    const top = document.querySelectorAll<HTMLTableRowElement>("tbody tr")[24].dataset.week!;
    expect(document.getElementById("year-title")!.textContent).toBe(top.slice(0, 4));
    expect(document.querySelector("#next, #previous")).toBeNull();
    document.getElementById("today")!.click();
    await vi.waitFor(() => expect(document.getElementById("year-title")!.textContent).toBe(String(weekStart(new Date()).getFullYear())));
    expect(scroll.scrollTop).toBe(24 * ROW_HEIGHT);
  });
  it("keeps the latest scroll anchor when the user reverses direction during history loads", async () => {
    await launch();
    const scroll = document.getElementById("calendar-scroll")!;
    let release!: (value: unknown) => void;
    let requested: number[] = [];
    const initial = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "load_years") {
        requested = args.years;
        return new Promise((resolve) => { release = resolve; });
      }
      return initial(command, args);
    });
    scroll.scrollTop = 62 * ROW_HEIGHT + 7;
    scroll.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    scroll.scrollTop = 2 * ROW_HEIGHT + 3;
    const expectedWeek = document.querySelectorAll<HTMLTableRowElement>("tbody tr")[2].dataset.week;
    scroll.dispatchEvent(new Event("scroll"));
    mocks.invoke.mockImplementation(initial);
    release(requested.map((year) => ({ year, months: [] })));
    await vi.waitFor(() => expect(scroll.scrollTop).toBe(24 * ROW_HEIGHT + 3));
    expect(document.querySelectorAll<HTMLTableRowElement>("tbody tr")[24].dataset.week).toBe(expectedWeek);
  });
  it("discards stale history navigation if Today is requested during the read", async () => {
    await launch();
    const scroll = document.getElementById("calendar-scroll")!;
    let release!: (value: unknown) => void;
    let requested: number[] = [];
    const initial = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementation(async (command, args) => {
      if (command === "load_years") {
        requested = args.years;
        return new Promise((resolve) => { release = resolve; });
      }
      return initial(command, args);
    });
    scroll.scrollTop = 62 * ROW_HEIGHT;
    scroll.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    document.getElementById("today")!.click();
    mocks.invoke.mockImplementation(initial);
    release(requested.map((year) => ({ year, months: [] })));
    await vi.waitFor(() => expect(scroll.getAttribute("aria-busy")).toBe("false"));
    expect(document.getElementById("year-title")!.textContent).toBe(String(weekStart(new Date()).getFullYear()));
    expect(scroll.scrollTop).toBe(24 * ROW_HEIGHT);
  });
  it("surfaces history load failures without shifting the window and supports explicit retry", async () => {
    await launch();
    const scroll = document.getElementById("calendar-scroll")!;
    const firstWeek = document.querySelector<HTMLTableRowElement>("tbody tr")!.dataset.week;
    mocks.invoke.mockRejectedValueOnce(new Error("Invalid 2028.json; unchanged"));
    scroll.scrollTop = 62 * ROW_HEIGHT + 5;
    scroll.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(document.getElementById("error")!.hidden).toBe(false));
    expect(document.querySelector<HTMLTableRowElement>("tbody tr")!.dataset.week).toBe(firstWeek);
    expect(document.getElementById("retry")!.hidden).toBe(false);
    document.getElementById("retry")!.click();
    await vi.waitFor(() => expect(scroll.scrollTop).toBe(24 * ROW_HEIGHT + 5));
  });
  it("resizes the rendered range without changing the current scroll offset", async () => {
    await launch();
    const scroll = document.getElementById("calendar-scroll")!;
    const originalWeek = document.querySelectorAll<HTMLTableRowElement>("tbody tr")[24].dataset.week;
    Object.defineProperty(scroll, "clientHeight", { value: 2400, configurable: true });
    resize();
    await vi.waitFor(() => expect(document.querySelectorAll("tbody tr").length).toBeGreaterThan(64));
    expect(scroll.scrollTop).toBe(24 * ROW_HEIGHT);
    expect(document.querySelectorAll<HTMLTableRowElement>("tbody tr")[24].dataset.week).toBe(originalWeek);
    Object.defineProperty(scroll, "clientHeight", { value: 300, configurable: true });
    resize();
    await vi.waitFor(() => expect(document.querySelectorAll("tbody tr")).toHaveLength(64));
    expect(scroll.scrollTop).toBe(24 * ROW_HEIGHT);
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
