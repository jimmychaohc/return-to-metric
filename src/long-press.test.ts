// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { installDateLongPress } from "./long-press";

let cleanup: () => void;
function fixture() {
  vi.useFakeTimers();
  document.body.innerHTML = '<div id="calendar"><button class="date-cell" data-date="2026-11-27">27</button></div>';
  const calendar = document.getElementById("calendar")!;
  const reset = vi.fn();
  const apply = vi.fn();
  cleanup = installDateLongPress(calendar, reset);
  calendar.addEventListener("click", apply);
  const button = () => calendar.querySelector<HTMLButtonElement>("button")!;
  const pointer = (type: string, values: Record<string, unknown> = {}) => {
    const event = new Event(type, { bubbles: true });
    Object.assign(event, { pointerType: "touch", isPrimary: true, pointerId: 1, clientX: 20, clientY: 20 }, values);
    button().dispatchEvent(event);
  };
  const click = () => button().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  return { calendar, reset, apply, button, pointer, click };
}
afterEach(() => { cleanup?.(); vi.useRealTimers(); document.body.innerHTML = ""; });

it("resets once after a hold and suppresses release click even after save replaces the button", () => {
  const f = fixture();
  f.pointer("pointerdown");
  vi.advanceTimersByTime(549);
  expect(f.reset).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(f.reset).toHaveBeenCalledTimes(1);
  f.calendar.innerHTML = f.calendar.innerHTML;
  f.pointer("pointerup");
  f.click();
  expect(f.apply).not.toHaveBeenCalled();
  f.pointer("pointerdown");
  f.pointer("pointerup");
  f.click();
  expect(f.apply).toHaveBeenCalledTimes(1);
});
it.each(["pointermove", "pointercancel", "pointerout", "scroll"])("cancels on %s without a default reset or a synthetic selected-state save", (type) => {
  const f = fixture();
  f.pointer("pointerdown");
  vi.advanceTimersByTime(300);
  if (type === "scroll") f.calendar.dispatchEvent(new Event("scroll"));
  else f.pointer(type, { clientX: 31, relatedTarget: null });
  vi.advanceTimersByTime(600);
  f.click();
  expect(f.reset).not.toHaveBeenCalled();
  expect(f.apply).not.toHaveBeenCalled();
});
it("keeps a short tap, ignores mouse holds, and permits keyboard activation after a hold", () => {
  const f = fixture();
  f.pointer("pointerdown");
  vi.advanceTimersByTime(200);
  f.pointer("pointerup");
  vi.advanceTimersByTime(600);
  f.click();
  expect(f.reset).not.toHaveBeenCalled();
  expect(f.apply).toHaveBeenCalledTimes(1);
  f.pointer("pointerdown", { pointerType: "mouse" });
  vi.advanceTimersByTime(600);
  expect(f.reset).not.toHaveBeenCalled();
  f.pointer("pointerdown");
  f.pointer("pointermove", { clientX: 25 });
  vi.advanceTimersByTime(550);
  expect(f.reset).toHaveBeenCalledTimes(1);
  f.button().click();
  expect(f.apply).toHaveBeenCalledTimes(2);
});
it("cancels a hold on a second touch and releases pending timers on cleanup", () => {
  const f = fixture();
  f.pointer("pointerdown");
  f.pointer("pointerdown", { pointerId: 2, isPrimary: false });
  vi.advanceTimersByTime(600);
  f.click();
  expect(f.reset).not.toHaveBeenCalled();
  expect(f.apply).not.toHaveBeenCalled();
  f.pointer("pointerdown");
  cleanup();
  vi.advanceTimersByTime(600);
  expect(f.reset).not.toHaveBeenCalled();
});
