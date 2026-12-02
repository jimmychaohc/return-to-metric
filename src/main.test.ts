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

async function launch(failBootstrap = false, isIos = false) {
  vi.resetModules();
  document.head.innerHTML = '<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">';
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
      return { directory: "/test/attendance-data", policy: { ...DEFAULT_POLICY }, isIos };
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

function touch(element: Element, type: "touchstart" | "touchend") {
  const point = { identifier: 1, clientX: 20, clientY: 20 };
  const event = new Event(type, { bubbles: true });
  Object.assign(event, { touches: type === "touchstart" ? [point] : [], changedTouches: [point] });
  element.dispatchEvent(event);
}

describe("calendar interface", () => {
  it("does not rebase if a history read finishes while a finger is down, and resumes on release", async () => {
    await launch(false, true);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { queueMicrotask(() => callback(0)); return 1; });
    const scroll = document.getElementById("calendar-scroll")!;
    const first = document.querySelector("tbody tr")!;
    let release!: () => void;
    const initial = mocks.invoke.getMockImplementation()!;
    mocks.invoke.mockImplementationOnce((_command, args) => new Promise((resolve) => {
      release = () => resolve(args.years.map((year: number) => ({ year, months: [] })));
    }));
    scroll.scrollTop = 62 * ROW_HEIGHT + 7;
    scroll.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    const button = document.querySelector(".date-cell")!;
    touch(button, "touchstart");
    release();
    await vi.waitFor(() => expect(scroll.getAttribute("aria-busy")).toBe("false"));
    expect(document.querySelector("tbody tr")).toBe(first);
    expect(scroll.scrollTop).toBe(62 * ROW_HEIGHT + 7);
    mocks.invoke.mockImplementation(initial);
    touch(button, "touchend");
    await vi.waitFor(() => expect(scroll.scrollTop).toBe(24 * ROW_HEIGHT + 7));
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "set_day")).toHaveLength(0);
  });
  it("defers an acknowledged-save redraw until release so the touch target stays connected", async () => {
    await launch(false, true);
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { queueMicrotask(() => callback(0)); return 1; });
    document.querySelector<HTMLInputElement>('input[value="plan-not-in-office"]')!.click();
    let release!: () => void;
    mocks.invoke.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    const button = document.querySelector<HTMLButtonElement>(".date-cell")!;
    const key = button.dataset.date!;
    button.click();
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    touch(button, "touchstart");
    release();
    await vi.waitFor(() => expect(document.getElementById("save-state")!.textContent).toBe("All changes saved"));
    expect(button.isConnected).toBe(true);
    expect(button.classList.contains("plan-not-in-office")).toBe(false);
    touch(button, "touchend");
    await vi.waitFor(() => expect(document.querySelector(`[data-date="${key}"]`)!.classList.contains("plan-not-in-office")).toBe(true));
    expect(button.isConnected).toBe(false);
  });
  it.each([false, true])("limits page zoom only on iOS (iOS: %s)", async (isIos) => {
    await launch(false, isIos);
    const viewport = document.querySelector<HTMLMetaElement>('meta[name="viewport"]')!.content;
    expect(viewport.includes("user-scalable=no")).toBe(isIos);
    expect(viewport.includes("maximum-scale=1")).toBe(isIos);
    expect(viewport.includes("minimum-scale=1")).toBe(isIos);
  });
  it("renders complete weeks, sticky weekday headings, month labels, and target warnings", async () => {
    await launch();
    expect([...document.querySelectorAll("thead th")].slice(1, 8).map((th) => th.getAttribute("aria-label"))).toEqual([
      "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday",
    ]);
    const rows = [...document.querySelectorAll("tbody tr")];
    expect(rows.length).toBe(64);
    for (const row of rows) {
      expect(row.querySelectorAll(".date-cell")).toHaveLength(7);
      const containsFirst = [...row.querySelectorAll(".date-cell")].some((cell) => cell.textContent === "1");
      expect(Boolean(row.querySelector(".month-gutter")!.textContent)).toBe(containsFirst);
      expect(row.querySelector(".weekly-stat")!.textContent).toBe("5.0");
      expect(row.querySelector(".weekly-stat")!.classList.contains("below-target")).toBe(false);
      expect([...row.querySelectorAll(".date-cell")].map((cell) => cell.classList.contains("in-office")))
        .toEqual([false, true, true, true, true, true, false]);
    }
    expect(document.querySelector('[aria-current="date"]')).not.toBeNull();
  });
  it("applies each selected state with single selection and preserves date focus", async () => {
    await launch();
    expect(document.querySelectorAll('input[name="attendance-state"]:checked')).toHaveLength(1);
    expect(document.querySelector<HTMLInputElement>('input[value="in-office"]')!.checked).toBe(true);
    const key = document.querySelector<HTMLButtonElement>(".date-cell")!.dataset.date!;
    expect(document.querySelectorAll('input[name="attendance-state"]')).toHaveLength(3);
    for (const status of ["in-office", "plan-not-in-office", "not-in-office"]) {
      document.querySelector<HTMLInputElement>(`input[name="attendance-state"][value="${status}"]`)!.click();
      expect(document.querySelectorAll('input[name="attendance-state"]:checked')).toHaveLength(1);
      const button = document.querySelector<HTMLButtonElement>(`[data-date="${key}"]`)!;
      button.focus();
      button.click();
      await vi.waitFor(() => expect(document.querySelector(`[data-date="${key}"]`)!.classList.contains(status)).toBe(true));
      expect((document.activeElement as HTMLButtonElement).dataset.date).toBe(key);
    }
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "set_day")).toHaveLength(3);
  });
  it("does not cycle or save again on repeated left clicks", async () => {
    await launch();
    const key = document.querySelector<HTMLButtonElement>(".date-cell")!.dataset.date!;
    document.querySelector<HTMLButtonElement>(`[data-date="${key}"]`)!.click();
    await vi.waitFor(() => expect(document.querySelector(`[data-date="${key}"]`)!.classList.contains("in-office")).toBe(true));
    document.querySelector<HTMLButtonElement>(`[data-date="${key}"]`)!.click();
    await vi.waitFor(() => expect(document.getElementById("save-state")!.textContent).toBe("All changes saved"));
    expect(document.querySelector(`[data-date="${key}"]`)!.classList.contains("in-office")).toBe(true);
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "set_day")).toHaveLength(1);
  });
  it("right-click always resets and suppresses the context menu regardless of selection", async () => {
    await launch();
    document.querySelector<HTMLInputElement>('input[value="plan-not-in-office"]')!.click();
    const key = document.querySelector<HTMLButtonElement>(".date-cell")!.dataset.date!;
    document.querySelector<HTMLButtonElement>(`[data-date="${key}"]`)!.click();
    await vi.waitFor(() => expect(document.querySelector(`[data-date="${key}"]`)!.classList.contains("plan-not-in-office")).toBe(true));
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
    expect(document.querySelector(`[data-date="${key}"]`)!.dispatchEvent(event)).toBe(false);
    expect(event.defaultPrevented).toBe(true);
    await vi.waitFor(() => expect(document.querySelector(`[data-date="${key}"]`)!.classList.contains("not-in-office")).toBe(true));
    const calls = mocks.invoke.mock.calls.filter(([command]) => command === "set_day");
    expect(calls.at(-1)![1].status).toBe("not-in-office");
    expect(document.querySelector<HTMLInputElement>('input[value="plan-not-in-office"]')!.checked).toBe(true);
  });
  it("right-click on a weekday restores white office default rather than red", async () => {
    await launch();
    const button = document.querySelectorAll<HTMLButtonElement>(".date-cell")[1];
    const key = button.dataset.date!;
    document.querySelector<HTMLInputElement>('input[value="not-in-office"]')!.click();
    document.querySelector<HTMLButtonElement>(`[data-date="${key}"]`)!.click();
    await vi.waitFor(() => expect(document.querySelector(`[data-date="${key}"]`)!.classList.contains("not-in-office")).toBe(true));
    document.querySelector(`[data-date="${key}"]`)!.dispatchEvent(new MouseEvent("contextmenu", { cancelable: true }));
    await vi.waitFor(() => expect(document.querySelector(`[data-date="${key}"]`)!.classList.contains("in-office")).toBe(true));
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "set_day").at(-1)![1].status).toBe("in-office");
  });
  it("restores weekday and weekend defaults by ordinary activation without changing the three-state selector", async () => {
    await launch();
    const buttons = document.querySelectorAll<HTMLButtonElement>(".date-cell");
    const weekend = buttons[0].dataset.date!;
    const weekday = buttons[1].dataset.date!;
    document.querySelector<HTMLInputElement>('input[value="plan-not-in-office"]')!.click();
    for (const key of [weekend, weekday]) {
      document.querySelector<HTMLButtonElement>(`[data-date="${key}"]`)!.click();
      await vi.waitFor(() => expect(document.querySelector(`[data-date="${key}"]`)!.classList.contains("plan-not-in-office")).toBe(true));
    }
    document.getElementById("restore-defaults")!.click();
    expect(document.getElementById("restore-defaults")!.getAttribute("aria-pressed")).toBe("true");
    for (const [key, state] of [[weekend, "not-in-office"], [weekday, "in-office"]]) {
      expect(document.querySelector(`[data-date="${key}"]`)!.getAttribute("aria-label")).toContain("Activate to restore default");
      document.querySelector<HTMLButtonElement>(`[data-date="${key}"]`)!.click();
      await vi.waitFor(() => expect(document.querySelector(`[data-date="${key}"]`)!.classList.contains(state)).toBe(true));
    }
    // Selecting even the already-checked state must exit reset mode.
    document.querySelector<HTMLInputElement>('input[value="plan-not-in-office"]')!.click();
    expect(document.getElementById("restore-defaults")!.getAttribute("aria-pressed")).toBe("false");
    document.querySelector<HTMLButtonElement>(`[data-date="${weekday}"]`)!.click();
    await vi.waitFor(() => expect(document.querySelector(`[data-date="${weekday}"]`)!.classList.contains("plan-not-in-office")).toBe(true));
    expect(document.querySelectorAll('input[name="attendance-state"]:checked')).toHaveLength(1);
  });
  it("exposes policy controls through an accessible mobile disclosure and keeps its summary up to date", async () => {
    await launch();
    const button = document.getElementById("policy-toggle")!;
    expect(button.getAttribute("aria-expanded")).toBe("false");
    button.click();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector(".policy-panel")!.classList.contains("policy-expanded")).toBe(true);
    (document.getElementById("target") as HTMLInputElement).value = "4";
    document.getElementById("policy-form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(button.textContent).toContain("target 4"));
    button.click();
    expect(button.getAttribute("aria-expanded")).toBe("false");
  });
  it.each([false, true])("captures the selected state at click time while the selector changes during a pending save (iOS: %s)", async (isIos) => {
    await launch(false, isIos);
    let release!: () => void;
    mocks.invoke.mockImplementationOnce(() => new Promise<void>((resolve) => { release = resolve; }));
    const key = document.querySelector<HTMLButtonElement>(".date-cell")!.dataset.date!;
    document.querySelector<HTMLButtonElement>(`[data-date="${key}"]`)!.click();
    document.querySelector<HTMLInputElement>('input[value="plan-not-in-office"]')!.click();
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    release();
    await vi.waitFor(() => expect(document.querySelector(`[data-date="${key}"]`)!.classList.contains("in-office")).toBe(true));
    expect(document.querySelector<HTMLInputElement>('input[value="plan-not-in-office"]')!.checked).toBe(true);
  });
  it("toggles rapid iOS activations but keeps Restore mode explicitly idempotent", async () => {
    await launch(false, true);
    document.querySelector<HTMLInputElement>('input[value="plan-not-in-office"]')!.click();
    const keys = [...document.querySelectorAll<HTMLButtonElement>(".date-cell")].slice(0, 2).map((button) => button.dataset.date!);
    for (const [index, key] of keys.entries()) {
      const button = document.querySelector<HTMLButtonElement>(`[data-date="${key}"]`)!;
      button.click();
      button.click();
      await vi.waitFor(() => expect(document.getElementById("save-state")!.textContent).toBe("All changes saved"));
      const state = index === 0 ? "not-in-office" : "in-office";
      expect(document.querySelector(`[data-date="${key}"]`)!.classList.contains(state)).toBe(true);
      expect(mocks.invoke.mock.calls.filter(([command]) => command === "set_day").slice(-2).map(([, args]) => args.status))
        .toEqual(["plan-not-in-office", state]);
      document.querySelector<HTMLButtonElement>(`[data-date="${key}"]`)!.click();
      await vi.waitFor(() => expect(document.querySelector(`[data-date="${key}"]`)!.classList.contains("plan-not-in-office")).toBe(true));
    }
    document.getElementById("restore-defaults")!.click();
    for (const key of keys) {
      const button = document.querySelector<HTMLButtonElement>(`[data-date="${key}"]`)!;
      button.click();
      button.click();
    }
    await vi.waitFor(() => expect(document.getElementById("save-state")!.textContent).toBe("All changes saved"));
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "set_day")).toHaveLength(8);
    expect(document.getElementById("restore-defaults")!.getAttribute("aria-pressed")).toBe("true");
  });
  it("does not reset iOS dates while a touch is held", async () => {
    await launch(false, true);
    document.querySelector<HTMLInputElement>('input[value="plan-not-in-office"]')!.click();
    const key = document.querySelector<HTMLButtonElement>(".date-cell")!.dataset.date!;
    document.querySelector<HTMLButtonElement>(`[data-date="${key}"]`)!.click();
    await vi.waitFor(() => expect(document.getElementById("save-state")!.textContent).toBe("All changes saved"));
    const button = document.querySelector<HTMLButtonElement>(`[data-date="${key}"]`)!;
    const touch = new Event("pointerdown", { bubbles: true });
    Object.assign(touch, { pointerType: "touch", isPrimary: true, pointerId: 1, clientX: 20, clientY: 20 });
    button.dispatchEvent(touch);
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(button.classList.contains("plan-not-in-office")).toBe(true);
    expect(mocks.invoke.mock.calls.filter(([command]) => command === "set_day")).toHaveLength(1);
    button.dispatchEvent(new Event("pointercancel", { bubbles: true }));
  });
  it("recalculates on policy changes and leaves equal-target cells uncolored", async () => {
    await launch();
    const target = document.getElementById("target") as HTMLInputElement;
    target.value = "0";
    document.getElementById("policy-form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await vi.waitFor(() => expect(mocks.invoke).toHaveBeenCalledWith("save_policy", { policy: { ...DEFAULT_POLICY, expectedDays: 0 } }));
    await vi.waitFor(() => expect(document.querySelectorAll(".weekly-stat.below-target")).toHaveLength(0));
  });
  it.each([false, true])("updates the heading on scroll, keeps a bounded window, and returns to Today (iOS: %s)", async (isIos) => {
    await launch(false, isIos);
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
