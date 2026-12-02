import "./style.css";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { STATUS_LABELS, calendarStats, dateKey, defaultStatus, isStatus, requiredYears, statPresentation, statusForDate } from "./domain";
import type { Policy, Status } from "./domain";
import { CalendarStore, nativeBackend } from "./storage";
import { installCalendarTouchIntent } from "./touch-intent";
import {
  OVERSCAN_WEEKS, ROW_HEIGHT, anchoredScrollTop, centeredWindow, planShift, viewingYear, windowWeeks,
} from "./viewport";

const app = document.querySelector<HTMLDivElement>("#app")!;
const store = new CalendarStore(nativeBackend);
const today = new Date();
let calendarWindow = centeredWindow(today, 0);
let weeks = windowWeeks(calendarWindow);
let ready = false;
let pending = 0;
let loading = false;
let changingPolicy = false;
let generation = 0;
let loadFailed = false;
let retryAction: () => void = () => void initialize();
let selectedStatus: Status = "in-office";
let restoringDefaults = false;
let closeListenerInstalled = false;
const longDate = new Intl.DateTimeFormat(undefined, { dateStyle: "full" });
const monthName = new Intl.DateTimeFormat(undefined, { month: "short" });
let touchIntent: ReturnType<typeof installCalendarTouchIntent> | undefined;
let renderDeferred = false;

app.innerHTML = `
  <main>
    <header class="app-header">
      <div><p class="eyebrow">A little planning, a clearer week</p><h1>Return to Metric<span class="title-dot" aria-hidden="true"></span></h1>
      <p class="subtitle">Your office days, at a glance.</p></div>
      <div class="save-info"><span class="save-dot" aria-hidden="true"></span><span id="save-state" role="status">Loading local files…</span></div>
    </header>
    <section class="policy-panel" aria-labelledby="policy-title">
      <button id="policy-toggle" class="policy-toggle" type="button" aria-expanded="false" aria-controls="policy-form policy-note">Office policy</button>
      <div class="policy-intro"><h2 id="policy-title">Your office policy</h2><p>Keep the best weeks in your rolling window.</p></div>
      <form id="policy-form">
        <label>Rolling window<span class="input-wrap"><input id="window" type="number" min="1" step="1" required aria-label="Rolling window in weeks"><span>weeks</span></span></label>
        <label>Drop lowest<span class="input-wrap"><input id="dropped" type="number" min="0" step="1" required aria-label="Lowest weeks to drop"><span>weeks</span></span></label>
        <label>Office target<span class="input-wrap"><input id="target" type="number" min="0" max="7" step="any" required aria-label="Expected office days per week"><span>days / week</span></span></label>
        <button type="submit" class="primary" id="apply">Apply policy</button>
      </form>
      <p class="policy-note" id="policy-note">The 3-day target is an editable starting value, not a statement of your company's policy.</p>
    </section>
    <div id="error" class="error-banner" role="alert" hidden><span id="error-text"></span><button id="retry" type="button">Retry loading</button><button id="dismiss" type="button" aria-label="Dismiss error">Dismiss</button></div>
    <section class="calendar-section" aria-labelledby="year-title">
      <div class="calendar-toolbar">
        <div class="year-nav"><h2 id="year-title" aria-live="polite"></h2><button id="today" type="button" class="today-button">Today</button><span id="week-loading" role="status"></span></div>
        <div class="attendance-controls"><fieldset class="state-selector" id="state-selector">
          <legend class="sr-only">Attendance state to apply</legend>
          <label><input type="radio" name="attendance-state" value="in-office" class="in-office" aria-label="In office" checked><span class="state-full">In office</span><span class="state-short" aria-hidden="true">In</span></label>
          <label><input type="radio" name="attendance-state" value="plan-not-in-office" class="plan-not-in-office" aria-label="Plan not in office"><span class="state-full">Plan not in office</span><span class="state-short" aria-hidden="true">Plan</span></label>
          <label><input type="radio" name="attendance-state" value="not-in-office" class="not-in-office" aria-label="Not in office"><span class="state-full">Not in office</span><span class="state-short" aria-hidden="true">Out</span></label>
        </fieldset>
        <button id="restore-defaults" class="restore-defaults" type="button" aria-label="Restore defaults" aria-pressed="false"><span class="state-full">Restore defaults</span><span class="state-short" aria-hidden="true">Restore</span></button></div>
      </div>
      <p class="calendar-help"><span class="defaults-help">White weekdays, red weekends by default, past and future. </span><span id="edit-help">Tap/click applies selection; right-click or Restore defaults resets a date.</span></p>
      <div class="calendar-scroll" id="calendar-scroll" tabindex="0" aria-label="Infinite attendance calendar. Scroll up or down for other weeks; use arrow or Page Up and Page Down keys.">
        <table class="calendar"><caption class="sr-only">Sunday to Saturday calendar with a rolling office-days average for each week.</caption>
          <colgroup><col class="month-col"><col span="7" class="day-col"><col class="stats-col"></colgroup>
          <thead><tr><th scope="col" class="month-heading" aria-label="Month"><span class="heading-full">Month</span></th>${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"].map((day) => `<th scope="col" aria-label="${day}"><span class="weekday-full">${day}</span><span class="weekday-short" aria-hidden="true">${day.slice(0, 3)}</span></th>`).join("")}<th scope="col" class="stats-heading" aria-label="Office days per week"><span class="heading-full">Office days<span>per week</span></span><span class="heading-short" aria-hidden="true">~</span></th></tr></thead>
          <tbody id="calendar-body"></tbody>
        </table>
      </div>
      <div class="calendar-footer"><span id="formula"></span><span><i class="swatch below-target" aria-hidden="true"></i> Below target</span></div>
    </section>
    <footer class="storage-footer"><span class="local-label">LOCAL & PRIVATE</span><span>Stored on disk. <span id="storage-path"></span></span></footer>
  </main>`;

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
function showError(error: unknown, retry?: () => void): void {
  element("error-text").textContent = errorMessage(error);
  element("error").hidden = false;
  retryAction = retry ?? (() => void initialize());
  element("retry").hidden = !retry && ready;
  updateSaveState();
}
function updateSaveState(): void {
  element("save-state").textContent = pending
    ? `Saving ${pending} change${pending === 1 ? "" : "s"}…`
    : !element("error").hidden ? "Needs attention"
    : ready ? "All changes saved" : "Loading local files…";
  element("save-state").parentElement!.classList.toggle("save-error", !element("error").hidden);
}
function updateControls(): void {
  element<HTMLButtonElement>("today").disabled = !ready || changingPolicy;
  element<HTMLButtonElement>("apply").disabled = !ready || changingPolicy || loading;
  element("week-loading").textContent = loading ? "Loading weeks…" : "";
  element("calendar-scroll").setAttribute("aria-busy", String(loading));
}
function showPolicy(): void {
  element<HTMLInputElement>("window").value = String(store.policy.windowWeeks);
  element<HTMLInputElement>("dropped").value = String(store.policy.droppedWeeks);
  element<HTMLInputElement>("dropped").max = String(store.policy.windowWeeks - 1);
  element<HTMLInputElement>("target").value = String(store.policy.expectedDays);
  element("policy-toggle").textContent = `Policy: ${store.policy.windowWeeks} weeks, drop ${store.policy.droppedWeeks}, target ${store.policy.expectedDays}`;
}
function saveDate(date: Date, status: Status, toggleToDefault = false): void {
  pending++;
  updateSaveState();
  void store.setStatus(date, status, toggleToDefault).then(renderCalendar).catch((error: unknown) => showError(error)).finally(() => {
    pending--;
    updateSaveState();
  });
}
function renderCalendar(): void {
  if (touchIntent?.isTouching()) {
    renderDeferred = true;
    return;
  }
  renderDeferred = false;
  const scroll = element("calendar-scroll");
  const scrollTop = scroll.scrollTop;
  const focused = document.activeElement instanceof HTMLButtonElement ? document.activeElement.dataset.date : undefined;
  const body = element("calendar-body");
  const stats = calendarStats(weeks, store.attendance, store.policy);
  const fragment = document.createDocumentFragment();
  weeks.forEach((week, index) => {
    const row = document.createElement("tr");
    row.dataset.week = dateKey(week[0]);
    const first = week.find((date) => date.getDate() === 1);
    const gutter = document.createElement("th");
    gutter.scope = "row";
    gutter.className = "month-gutter";
    gutter.textContent = first ? monthName.format(first) : "";
    if (first) row.classList.add("month-start");
    row.append(gutter);
    week.forEach((date) => {
      const key = dateKey(date);
      const status = statusForDate(date, store.attendance);
      const cell = document.createElement("td");
      const button = document.createElement("button");
      button.type = "button";
      button.className = `date-cell ${status}`;
      button.dataset.date = key;
      const reset = restoringDefaults || (store.isIos && status === selectedStatus);
      const action = reset ? `restore default: ${STATUS_LABELS[defaultStatus(date)]}` : `apply ${STATUS_LABELS[selectedStatus]}`;
      button.setAttribute("aria-label", `${longDate.format(date)}: ${STATUS_LABELS[status]}. Activate to ${action}${store.isIos ? "" : `; right-click to restore default: ${STATUS_LABELS[defaultStatus(date)]}`}.`);
      button.title = `${longDate.format(date)} · ${STATUS_LABELS[status]}`;
      button.textContent = String(date.getDate());
      if (key === dateKey(today)) {
        button.classList.add("current-day");
        button.setAttribute("aria-current", "date");
      }
      button.addEventListener("click", () => saveDate(date, restoringDefaults ? defaultStatus(date) : selectedStatus, store.isIos && !restoringDefaults));
      button.addEventListener("contextmenu", (event) => {
        event.preventDefault();
        if (!store.isIos) saveDate(date, defaultStatus(date));
      });
      cell.append(button);
      row.append(cell);
    });
    const presentation = statPresentation(stats[index], store.policy.expectedDays);
    const stat = document.createElement("td");
    stat.className = `weekly-stat${presentation.below ? " below-target" : ""}`;
    stat.textContent = presentation.text;
    const count = store.policy.windowWeeks - store.policy.droppedWeeks;
    stat.title = `Week of ${longDate.format(week[0])}: ${stats[index]} days/week across ${count} retained weeks. Target: ${store.policy.expectedDays}.${presentation.below ? " Below target." : " Meets target."}`;
    stat.setAttribute("aria-label", `${presentation.text} office days per week; ${presentation.below ? "below" : "meets"} target of ${store.policy.expectedDays}`);
    row.append(stat);
    fragment.append(row);
  });
  touchIntent?.invalidate();
  body.replaceChildren(fragment);
  scroll.scrollTop = scrollTop;
  if (focused) {
    const button = body.querySelector<HTMLButtonElement>(`button[data-date="${focused}"]`);
    (button ?? scroll).focus({ preventScroll: true });
  }
  element("formula").textContent = `${store.policy.windowWeeks} weeks, including this row · drop ${store.policy.droppedWeeks} lowest · average remaining ${store.policy.windowWeeks - store.policy.droppedWeeks}`;
  updateViewingYear();
}
function updateViewingYear(): void {
  element("year-title").textContent = String(viewingYear(calendarWindow, element("calendar-scroll").scrollTop));
}
function renderCalendarAt(scrollTop: number): void {
  const scroll = element("calendar-scroll");
  const overflow = scroll.style.overflow;
  if (store.isIos) {
    // Retire WebKit's momentum scrolling node before rebasing its coordinates.
    // Otherwise it replays the old offset and repeatedly shifts the date window.
    scroll.style.overflow = "hidden";
    void scroll.offsetHeight;
  }
  try {
    renderCalendar();
    scroll.scrollTop = scrollTop;
    updateViewingYear();
  } finally {
    if (store.isIos) scroll.style.overflow = overflow;
  }
}
function sameShift(left: ReturnType<typeof planShift>, right: ReturnType<typeof planShift>): boolean {
  return left?.window.start.getTime() === right?.window.start.getTime() && left?.window.count === right?.window.count;
}
async function extendCalendar(): Promise<void> {
  if (!ready || loading || changingPolicy || loadFailed || touchIntent?.isTouching()) return;
  const scroll = element("calendar-scroll");
  const shift = planShift(calendarWindow, scroll.scrollTop, scroll.clientHeight);
  if (!shift) return;
  const request = generation;
  loading = true;
  updateControls();
  try {
    const nextWeeks = windowWeeks(shift.window);
    await store.ensureYears(requiredYears(nextWeeks, store.policy));
    if (request !== generation) return;
    if (touchIntent?.isTouching()) return;
    // Users can keep scrolling during disk reads. Re-plan rather than anchor to stale coordinates.
    const latest = planShift(calendarWindow, scroll.scrollTop, scroll.clientHeight);
    if (!sameShift(shift, latest)) return;
    const nextScrollTop = anchoredScrollTop(scroll.scrollTop, shift.deltaWeeks);
    calendarWindow = shift.window;
    weeks = nextWeeks;
    renderCalendarAt(nextScrollTop);
  } catch (error) {
    if (request !== generation) return;
    loadFailed = true;
    showError(error, () => {
      loadFailed = false;
      element("error").hidden = true;
      updateSaveState();
      void extendCalendar();
    });
  } finally {
    if (request === generation) {
      loading = false;
      updateControls();
      if (!loadFailed && !touchIntent?.isTouching()) void extendCalendar();
    }
  }
}
async function returnToday(): Promise<void> {
  const request = ++generation;
  loading = true;
  loadFailed = false;
  updateControls();
  try {
    const nextWindow = centeredWindow(today, element("calendar-scroll").clientHeight);
    const nextWeeks = windowWeeks(nextWindow);
    await store.ensureYears(requiredYears(nextWeeks, store.policy));
    if (request !== generation) return;
    calendarWindow = nextWindow;
    weeks = nextWeeks;
    renderCalendarAt(OVERSCAN_WEEKS * ROW_HEIGHT);
    focusToday();
  } catch (error) {
    if (request === generation) showError(error, () => void returnToday());
  } finally {
    if (request === generation) {
      loading = false;
      updateControls();
      void extendCalendar();
    }
  }
}
function focusToday(): void {
  element("calendar-scroll").scrollTop = OVERSCAN_WEEKS * ROW_HEIGHT;
  document.querySelector<HTMLButtonElement>('[aria-current="date"]')?.focus({ preventScroll: true });
  updateViewingYear();
}
element("calendar-scroll").addEventListener("scroll", () => {
  if (!ready) return;
  updateViewingYear();
  void extendCalendar();
}, { passive: true });
const resizeObserver = new ResizeObserver(() => {
  if (!ready) return;
  updateViewingYear();
  void extendCalendar();
});
resizeObserver.observe(element("calendar-scroll"));
element("today").addEventListener("click", () => void returnToday());
function selectState(event: Event): void {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || !input.checked) return;
  if (!isStatus(input.value)) {
    showError("The selected attendance state is invalid. Reload the application.");
    return;
  }
  if (!restoringDefaults && selectedStatus === input.value) return;
  selectedStatus = input.value;
  restoringDefaults = false;
  updateEditMode();
  if (ready) renderCalendar();
}
element("state-selector").addEventListener("change", selectState);
element("state-selector").addEventListener("click", selectState);
function updateEditMode(): void {
  element("restore-defaults").setAttribute("aria-pressed", String(restoringDefaults));
  element("edit-help").textContent = restoringDefaults
    ? "Tap/click dates to restore their weekday/weekend defaults. Select a state to finish resetting."
    : "Tap/click applies selection; right-click or Restore defaults resets a date.";
}
element("restore-defaults").addEventListener("click", () => {
  restoringDefaults = !restoringDefaults;
  updateEditMode();
  if (ready) renderCalendar();
});
element("policy-toggle").addEventListener("click", () => {
  const expanded = element("policy-toggle").getAttribute("aria-expanded") !== "true";
  element("policy-toggle").setAttribute("aria-expanded", String(expanded));
  document.querySelector(".policy-panel")!.classList.toggle("policy-expanded", expanded);
});
element("dismiss").addEventListener("click", () => {
  element("error").hidden = true;
  updateSaveState();
});
element("retry").addEventListener("click", () => retryAction());
element<HTMLInputElement>("window").addEventListener("input", () => {
  element<HTMLInputElement>("dropped").max = String(Number(element<HTMLInputElement>("window").value) - 1);
});
element<HTMLFormElement>("policy-form").addEventListener("submit", (event) => {
  event.preventDefault();
  const policy: Policy = {
    windowWeeks: element<HTMLInputElement>("window").valueAsNumber,
    droppedWeeks: element<HTMLInputElement>("dropped").valueAsNumber,
    expectedDays: element<HTMLInputElement>("target").valueAsNumber,
  };
  try {
    const years = requiredYears(weeks, policy);
    generation++;
    loading = false;
    changingPolicy = true;
    pending++;
    updateControls();
    updateSaveState();
    void store.setPolicy(policy, years).then(() => {
      showPolicy();
      renderCalendar();
    }).catch(showError).finally(() => {
      changingPolicy = false;
      pending--;
      updateSaveState();
      updateControls();
      void extendCalendar();
    });
  } catch (error) {
    showError(error);
  }
});
async function initialize(): Promise<void> {
  ready = false;
  generation++;
  loading = false;
  updateControls();
  try {
    await store.initialize();
    app.classList.toggle("ios", store.isIos);
    if (store.isIos) {
      touchIntent ??= installCalendarTouchIntent(element("calendar-scroll"), () => {
        requestAnimationFrame(() => {
          if (renderDeferred) renderCalendar();
          void extendCalendar();
        });
      });
      document.querySelector<HTMLMetaElement>('meta[name="viewport"]')!.content =
        "width=device-width, initial-scale=1, minimum-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover";
    }
    calendarWindow = centeredWindow(today, element("calendar-scroll").clientHeight);
    weeks = windowWeeks(calendarWindow);
    await store.ensureYears(requiredYears(weeks, store.policy));
    if ("__TAURI_INTERNALS__" in window && !closeListenerInstalled) {
      await getCurrentWindow().onCloseRequested((event) => {
        if (pending) {
          event.preventDefault();
          showError("Changes are still saving. Wait for the saving indicator to finish, then close the window again.");
        }
      });
      closeListenerInstalled = true;
    }
    showPolicy();
    element("storage-path").textContent = store.directory;
    element("storage-path").parentElement!.title = store.directory;
    renderCalendar();
    ready = true;
    element("error").hidden = true;
    focusToday();
  } catch (error) {
    showError(`Could not load local data. ${errorMessage(error)}${"__TAURI_INTERNALS__" in window ? "" : " Open this application using npm run tauri dev; a browser alone has no disk backend."}`);
  } finally {
    updateControls();
    updateSaveState();
  }
}
showPolicy();
void initialize();
