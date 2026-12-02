export function installCalendarTouchIntent(calendar: HTMLElement, onRelease: () => void) {
  let touching = false;
  let candidate: { id: number; x: number; y: number; date: string | undefined; valid: boolean } | undefined;
  let blockClick = false;
  const listeners = new AbortController();
  const options = { capture: true, passive: true, signal: listeners.signal };
  const dateAt = (target: EventTarget | null) => target instanceof Element
    ? target.closest<HTMLElement>(".date-cell")?.dataset.date : undefined;
  const invalidate = () => {
    if (candidate) candidate.valid = false;
    blockClick = true;
  };
  document.addEventListener("touchstart", (event) => {
    if (!(event.target instanceof Node) || !calendar.contains(event.target)) {
      if (touching) invalidate();
      return;
    }
    touching = true;
    const touch = event.changedTouches[0];
    candidate = {
      id: touch.identifier, x: touch.clientX, y: touch.clientY,
      date: dateAt(event.target), valid: event.touches.length === 1,
    };
    blockClick = !candidate.valid;
  }, options);
  document.addEventListener("touchmove", (event) => {
    const active = candidate;
    if (!touching || !active) return;
    const touch = [...event.touches].find((touch) => touch.identifier === active.id);
    if (!touch || event.touches.length !== 1 ||
        Math.hypot(touch.clientX - active.x, touch.clientY - active.y) > 10) invalidate();
  }, options);
  const release = (event: TouchEvent) => {
    if (!touching) return;
    const touch = [...event.changedTouches].find((touch) => touch.identifier === candidate?.id);
    if (event.type === "touchcancel" || event.touches.length ||
        !candidate?.valid || !touch ||
        Math.hypot(touch.clientX - candidate.x, touch.clientY - candidate.y) > 10 ||
        dateAt(event.target) !== candidate.date) invalidate();
    touching = event.touches.length > 0;
    if (touching) return;
    candidate = undefined;
    onRelease();
  };
  document.addEventListener("touchend", release, options);
  document.addEventListener("touchcancel", release, options);
  calendar.addEventListener("pointercancel", (event) => {
    if (event.pointerType === "touch") invalidate();
  }, options);
  calendar.addEventListener("pointerdown", (event) => {
    if (event.pointerType === "mouse" && !touching) blockClick = false;
  }, options);
  calendar.addEventListener("scroll", () => { if (touching) invalidate(); }, options);
  calendar.addEventListener("click", (event) => {
    // Keyboard and accessibility activation have no physical touch sequence.
    if (event.detail === 0 || !dateAt(event.target) || !blockClick) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }, { capture: true, signal: listeners.signal });
  return {
    isTouching: () => touching,
    invalidate,
    dispose: () => listeners.abort(),
  };
}
