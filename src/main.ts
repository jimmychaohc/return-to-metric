import "./style.css";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { STATUS_LABELS, calendarStats, calendarWeeks, dateKey, requiredYears, statPresentation } from "./domain";
import type { Policy } from "./domain";
import { CalendarStore, nativeBackend } from "./storage";

const app = document.querySelector<HTMLDivElement>("#app")!;
const store = new CalendarStore(nativeBackend);
const today = new Date();
let year = today.getFullYear();
let weeks = calendarWeeks(year);
let ready = false;
let pending = 0;
let navigating = false;
let closeListenerInstalled = false;
const longDate = new Intl.DateTimeFormat(undefined, { dateStyle: "full" });
const monthName = new Intl.DateTimeFormat(undefined, { month: "short" });

app.innerHTML = `
  <main>
    <header class="app-header">
      <div><p class="eyebrow">A little planning, a clearer week</p><h1>Return to Metric<span class="title-dot" aria-hidden="true"></span></h1>
      <p class="subtitle">Your office days, at a glance.</p></div>
      <div class="save-info"><span class="save-dot" aria-hidden="true"></span><span id="save-state" role="status">Loading local files…</span></div>
    </header>
    <section class="policy-panel" aria-labelledby="policy-title">
      <div class="policy-intro"><h2 id="policy-title">Your office policy</h2><p>Keep the best weeks in your rolling window.</p></div>
      <form id="policy-form">
        <label>Rolling window<span class="input-wrap"><input id="window" type="number" min="1" step="1" required aria-label="Rolling window in weeks"><span>weeks</span></span></label>
        <label>Drop lowest<span class="input-wrap"><input id="dropped" type="number" min="0" step="1" required aria-label="Lowest weeks to drop"><span>weeks</span></span></label>
        <label>Office target<span class="input-wrap"><input id="target" type="number" min="0" max="7" step="any" required aria-label="Expected office days per week"><span>days / week</span></span></label>
        <button type="submit" class="primary" id="apply">Apply policy</button>
      </form>
      <p class="policy-note">The 3-day target is an editable starting value, not a statement of your company's policy.</p>
    </section>
    <div id="error" class="error-banner" role="alert" hidden><span id="error-text"></span><button id="retry" type="button">Retry loading</button><button id="dismiss" type="button" aria-label="Dismiss error">Dismiss</button></div>
    <section class="calendar-section" aria-labelledby="year-title">
      <div class="calendar-toolbar">
        <div class="year-nav"><button id="previous" type="button" aria-label="Previous year">←</button><h2 id="year-title"></h2><button id="next" type="button" aria-label="Next year">→</button><button id="today" type="button" class="today-button">Today</button></div>
        <div class="legend" aria-label="Attendance states">
          <span><i class="swatch in-office" aria-hidden="true"></i>In office</span>
          <span><i class="swatch plan-in-office" aria-hidden="true"></i>Plan in</span>
          <span><i class="swatch plan-not-in-office" aria-hidden="true"></i>Plan out</span>
          <span><i class="swatch not-in-office" aria-hidden="true"></i>Not in office</span>
        </div>
      </div>
      <p class="calendar-help">Click a date to cycle: in office → plan in → plan out → not in office. Blue and orange days count.</p>
      <div class="calendar-scroll" id="calendar-scroll" tabindex="0" aria-label="Scrollable yearly attendance calendar">
        <table class="calendar"><caption class="sr-only">Sunday to Saturday calendar with a rolling office-days average for each week.</caption>
          <colgroup><col class="month-col"><col span="7" class="day-col"><col class="stats-col"></colgroup>
          <thead><tr><th scope="col" class="month-heading">Month</th><th scope="col">Sunday</th><th scope="col">Monday</th><th scope="col">Tuesday</th><th scope="col">Wednesday</th><th scope="col">Thursday</th><th scope="col">Friday</th><th scope="col">Saturday</th><th scope="col" class="stats-heading">Office days<span>per week</span></th></tr></thead>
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
function showError(error: unknown): void {
  element("error-text").textContent = errorMessage(error);
  element("error").hidden = false;
  element("retry").hidden = ready;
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
  element<HTMLButtonElement>("previous").disabled = !ready || navigating || year <= 2;
  element<HTMLButtonElement>("next").disabled = !ready || navigating || year >= 9998;
  element<HTMLButtonElement>("today").disabled = !ready || navigating;
  element<HTMLButtonElement>("apply").disabled = !ready || navigating;
}
function showPolicy(): void {
  element<HTMLInputElement>("window").value = String(store.policy.windowWeeks);
  element<HTMLInputElement>("dropped").value = String(store.policy.droppedWeeks);
  element<HTMLInputElement>("dropped").max = String(store.policy.windowWeeks - 1);
  element<HTMLInputElement>("target").value = String(store.policy.expectedDays);
}
function renderCalendar(): void {
  const focused = document.activeElement instanceof HTMLButtonElement ? document.activeElement.dataset.date : undefined;
  element("year-title").textContent = String(year);
  const body = element("calendar-body");
  const stats = calendarStats(weeks, store.attendance, store.policy);
  const fragment = document.createDocumentFragment();
  weeks.forEach((week, index) => {
    const row = document.createElement("tr");
    const first = week.find((date) => date.getDate() === 1);
    const gutter = document.createElement("th");
    gutter.scope = "row";
    gutter.className = "month-gutter";
    gutter.textContent = first ? monthName.format(first) : "";
    if (first) row.classList.add("month-start");
    row.append(gutter);
    week.forEach((date) => {
      const key = dateKey(date);
      const status = store.attendance.get(key) ?? "not-in-office";
      const cell = document.createElement("td");
      const button = document.createElement("button");
      button.type = "button";
      button.className = `date-cell ${status}${date.getFullYear() !== year ? " adjacent-year" : ""}`;
      button.dataset.date = key;
      button.setAttribute("aria-label", `${longDate.format(date)}: ${STATUS_LABELS[status]}. Activate to change status.`);
      button.title = `${longDate.format(date)} · ${STATUS_LABELS[status]}`;
      button.textContent = String(date.getDate());
      if (key === dateKey(today)) {
        button.classList.add("current-day");
        button.setAttribute("aria-current", "date");
      }
      button.addEventListener("click", () => {
        pending++;
        updateSaveState();
        void store.toggle(date).then(renderCalendar).catch(showError).finally(() => {
          pending--;
          updateSaveState();
        });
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
  body.replaceChildren(fragment);
  if (focused) body.querySelector<HTMLButtonElement>(`button[data-date="${focused}"]`)?.focus({ preventScroll: true });
  element("formula").textContent = `${store.policy.windowWeeks} weeks, including this row · drop ${store.policy.droppedWeeks} lowest · average remaining ${store.policy.windowWeeks - store.policy.droppedWeeks}`;
}
async function navigate(nextYear: number, scrollToday = false): Promise<void> {
  navigating = true;
  updateControls();
  try {
    const nextWeeks = calendarWeeks(nextYear);
    await store.ensureYears(requiredYears(nextWeeks, store.policy));
    year = nextYear;
    weeks = nextWeeks;
    renderCalendar();
    if (scrollToday) focusToday();
    else element("calendar-scroll").scrollTop = 0;
  } catch (error) {
    showError(error);
  } finally {
    navigating = false;
    updateControls();
  }
}
function focusToday(): void {
  const button = document.querySelector<HTMLButtonElement>('[aria-current="date"]');
  if (button) {
    const row = button.closest("tr")!;
    const scroll = element("calendar-scroll");
    scroll.scrollTop = row.offsetTop - scroll.querySelector("thead")!.getBoundingClientRect().height - 16;
    button.focus({ preventScroll: true });
  }
}
element("previous").addEventListener("click", () => void navigate(year - 1));
element("next").addEventListener("click", () => void navigate(year + 1));
element("today").addEventListener("click", () => void navigate(today.getFullYear(), true));
element("dismiss").addEventListener("click", () => {
  element("error").hidden = true;
  updateSaveState();
});
element("retry").addEventListener("click", () => void initialize());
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
    navigating = true;
    pending++;
    updateControls();
    updateSaveState();
    void store.setPolicy(policy, years).then(() => {
      showPolicy();
      renderCalendar();
    }).catch(showError).finally(() => {
      navigating = false;
      pending--;
      updateSaveState();
      updateControls();
    });
  } catch (error) {
    showError(error);
  }
});
async function initialize(): Promise<void> {
  ready = false;
  updateControls();
  try {
    await store.initialize();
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
