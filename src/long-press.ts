const HOLD_MS = 550;
const MOVE_TOLERANCE = 10;

export function installDateLongPress(calendar: HTMLElement, reset: (button: HTMLButtonElement) => void): () => void {
  let active: { id: number; x: number; y: number; button: HTMLButtonElement; timer: ReturnType<typeof setTimeout> } | undefined;
  let suppressedDate: string | undefined;
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  function cancel(suppressClick = false): void {
    if (!active) return;
    if (suppressClick) suppressedDate = active.button.dataset.date;
    clearTimeout(active.timer);
    active = undefined;
  }
  calendar.addEventListener("pointerdown", (event) => {
    if (event.pointerType !== "touch") return;
    if (!event.isPrimary) { cancel(true); return; }
    cancel();
    suppressedDate = undefined;
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>(".date-cell") : null;
    if (!button || button.disabled) return;
    active = {
      id: event.pointerId, x: event.clientX, y: event.clientY, button,
      timer: setTimeout(() => {
        if (!active || !button.isConnected) { cancel(); return; }
        suppressedDate = button.dataset.date;
        cancel();
        reset(button);
      }, HOLD_MS),
    };
  }, options);
  document.addEventListener("pointermove", (event) => {
    if (active && event.pointerId === active.id &&
        Math.hypot(event.clientX - active.x, event.clientY - active.y) > MOVE_TOLERANCE) cancel(true);
  }, options);
  document.addEventListener("pointerup", (event) => {
    if (event.pointerId === active?.id) cancel();
  }, options);
  document.addEventListener("pointercancel", (event) => {
    if (event.pointerId === active?.id) cancel(true);
  }, options);
  calendar.addEventListener("pointerout", (event) => {
    if (active && event.pointerId === active.id &&
        (!(event.relatedTarget instanceof Node) || !active.button.contains(event.relatedTarget))) cancel(true);
  }, options);
  calendar.addEventListener("scroll", () => cancel(true), { ...options, passive: true });
  calendar.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>(".date-cell") : null;
    // Key-based suppression survives the DOM replacement after the acknowledged reset.
    if (button && button.dataset.date === suppressedDate && event.detail !== 0) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, { ...options, capture: true });
  return () => { cancel(); listeners.abort(); };
}
