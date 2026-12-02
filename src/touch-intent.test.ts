// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { installCalendarTouchIntent } from "./touch-intent";

let dispose: () => void;
function fixture() {
  document.body.innerHTML = '<div id="calendar"><button class="date-cell" data-date="2026-12-01">1</button></div>';
  const calendar = document.getElementById("calendar")!;
  const release = vi.fn();
  const apply = vi.fn();
  const intent = installCalendarTouchIntent(calendar, release);
  dispose = intent.dispose;
  calendar.addEventListener("click", apply);
  const button = () => calendar.querySelector<HTMLButtonElement>("button")!;
  const touch = (type: string, x = 20, count = type === "touchend" || type === "touchcancel" ? 0 : 1) => {
    const point = { identifier: 1, clientX: x, clientY: 20 };
    const event = new Event(type, { bubbles: true });
    Object.assign(event, { touches: Array.from({ length: count }, () => point), changedTouches: [point] });
    button().dispatchEvent(event);
  };
  const click = (detail = 1) => button().dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail }));
  return { calendar, release, apply, intent, button, touch, click };
}
afterEach(() => { dispose?.(); document.body.innerHTML = ""; });

it.each(["move", "scroll", "cancel", "pointercancel", "multitouch"])("blocks activation from %s but accepts the very next stationary tap", (reason) => {
  const f = fixture();
  f.touch("touchstart");
  if (reason === "move") {
    f.touch("touchmove", 40);
    f.touch("touchmove", 20);
  } else if (reason === "scroll") {
    f.calendar.dispatchEvent(new Event("scroll"));
  } else if (reason === "multitouch") {
    f.touch("touchstart", 20, 2);
  } else if (reason === "pointercancel") {
    const event = new Event("pointercancel", { bubbles: true });
    Object.assign(event, { pointerType: "touch" });
    f.button().dispatchEvent(event);
  }
  expect(f.intent.isTouching()).toBe(true);
  f.touch(reason === "cancel" ? "touchcancel" : "touchend");
  expect(f.intent.isTouching()).toBe(false);
  f.calendar.innerHTML = f.calendar.innerHTML;
  expect(f.click()).toBe(false);
  expect(f.apply).not.toHaveBeenCalled();
  f.touch("touchstart");
  f.touch("touchend");
  f.click();
  expect(f.apply).toHaveBeenCalledOnce();
  expect(f.release).toHaveBeenCalledTimes(2);
});

it("keeps keyboard/accessibility activation and mouse clicks available after cancelled touches", () => {
  const f = fixture();
  f.touch("touchstart");
  f.touch("touchcancel");
  f.click(0);
  expect(f.apply).toHaveBeenCalledOnce();
  const mouse = new Event("pointerdown", { bubbles: true });
  Object.assign(mouse, { pointerType: "mouse" });
  f.button().dispatchEvent(mouse);
  f.click();
  expect(f.apply).toHaveBeenCalledTimes(2);
});

it("invalidates a pending tap across an explicit calendar replacement without suppressing later taps", () => {
  const f = fixture();
  f.touch("touchstart");
  f.intent.invalidate();
  f.touch("touchend");
  f.calendar.innerHTML = f.calendar.innerHTML;
  f.click();
  expect(f.apply).not.toHaveBeenCalled();
  f.touch("touchstart");
  f.touch("touchend");
  f.click();
  expect(f.apply).toHaveBeenCalledOnce();
});
