import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

// A test-only IPC fixture: layout runs in WebKit, while Rust tests cover real disk writes.
async function openCalendar(page: Page) {
  await page.addInitScript(() => {
    const days = new Map<string, string>();
    Object.defineProperty(window, "__TAURI_INTERNALS__", {
      value: {
        metadata: { currentWindow: { label: "main" } },
        transformCallback: () => 1,
        invoke: async (command: string, args: Record<string, unknown> = {}) => {
          if (command === "bootstrap") {
            return {
              directory: "/layout-test/attendance-data",
              policy: { windowWeeks: 12, droppedWeeks: 4, expectedDays: 3 },
            };
          }
          if (command === "load_years") {
            return (args.years as number[]).map((year) => ({
              year,
              months: Array.from({ length: 12 }, (_, month) => ({
                month: month + 1,
                days: [...days.entries()].filter(([key]) => key.startsWith(`${year}-${month + 1}-`))
                  .map(([key, status]) => ({ day: Number(key.split("-")[2]), status })),
              })),
            }));
          }
          if (command === "set_day") {
            const key = `${args.year}-${args.month}-${args.day}`;
            if (args.status === "not-in-office") days.delete(key);
            else days.set(key, String(args.status));
          }
          return 1;
        },
      },
    });
  });
  await page.goto("/");
  await expect(page.locator("#save-state")).toHaveText("All changes saved");
  await expect(page.locator("#calendar-body tr")).toHaveCount(64);
}

async function waitForAnchor(page: Page, index: number, fraction = 7.5) {
  const expected = await page.locator("#calendar-scroll").evaluate((scroll, input) => {
    const rows = [...scroll.querySelectorAll<HTMLTableRowElement>("tbody tr")];
    const week = rows[input.index].dataset.week!;
    scroll.scrollTop = input.index * 66 + input.fraction;
    return { week, fraction: scroll.scrollTop - input.index * 66 };
  }, { index, fraction });
  await expect.poll(() => page.locator("#week-loading").textContent()).toBe("");
  await expect.poll(() => page.locator("#calendar-scroll").evaluate((scroll) => scroll.scrollTop)).toBe(24 * 66 + expected.fraction);
  expect(await page.locator("#calendar-body tr").nth(24).getAttribute("data-week")).toBe(expected.week);
  return expected.week;
}

test("fits the window at native supported sizes with sticky header, visible footers, and no outer scroll", async ({ page }) => {
  await openCalendar(page);
  for (const size of [{ width: 780, height: 672 }, { width: 1200, height: 872 }, { width: 1440, height: 1072 }]) {
    await page.setViewportSize(size);
    await page.waitForTimeout(50);
    const metrics = await page.evaluate(() => {
      const scroll = document.getElementById("calendar-scroll")!;
      const header = scroll.querySelector("thead th")!.getBoundingClientRect();
      const footer = document.querySelector(".storage-footer")!.getBoundingClientRect();
      const formula = document.querySelector(".calendar-footer")!.getBoundingClientRect();
      const rowHeights = [...scroll.querySelectorAll("tbody tr")].map((row) => row.getBoundingClientRect().height);
      return {
        bodyHeight: document.body.scrollHeight, windowHeight: innerHeight,
        rootHeight: document.documentElement.scrollHeight,
        footerBottom: footer.bottom, formulaBottom: formula.bottom,
        headerTop: header.top, scrollTop: scroll.getBoundingClientRect().top,
        calendarHeight: scroll.clientHeight,
        scrollbar: getComputedStyle(scroll).scrollbarWidth,
        scrollbarDisplay: getComputedStyle(scroll, "::-webkit-scrollbar").display,
        rowHeights,
      };
    });
    expect(metrics.bodyHeight).toBeLessThanOrEqual(metrics.windowHeight);
    expect(metrics.rootHeight).toBeLessThanOrEqual(metrics.windowHeight);
    expect(metrics.footerBottom).toBeLessThanOrEqual(metrics.windowHeight);
    expect(metrics.formulaBottom).toBeLessThanOrEqual(metrics.windowHeight);
    expect(metrics.calendarHeight).toBeGreaterThan(150);
    expect(metrics.headerTop - metrics.scrollTop).toBeCloseTo(1, 0);
    expect(metrics.scrollbar === "none" || metrics.scrollbarDisplay === "none").toBe(true);
    expect(new Set(metrics.rowHeights)).toEqual(new Set([66]));
  }
});

test("scrolls smoothly in both directions with bounded rows and exact fractional anchoring", async ({ page }) => {
  await openCalendar(page);
  for (let step = 0; step < 8; step++) {
    const week = await waitForAnchor(page, 52);
    await expect(page.locator("#calendar-body tr")).toHaveCount(64);
    await expect(page.locator("#year-title")).toHaveText(week.slice(0, 4));
  }
  for (let step = 0; step < 8; step++) await waitForAnchor(page, 2);
  await page.locator("#today").click();
  await expect(page.locator('[aria-current="date"]')).toBeVisible();
  await page.locator("#calendar-scroll").focus();
  const before = await page.locator("#calendar-scroll").evaluate((scroll) => scroll.scrollTop);
  await page.keyboard.press("PageDown");
  await expect.poll(() => page.locator("#calendar-scroll").evaluate((scroll) => scroll.scrollTop)).toBeGreaterThan(before);
});

test("uses the Sunday year across New Year and preserves edited dates after offloading their rows", async ({ page }) => {
  await openCalendar(page);
  const target = page.locator('[aria-current="date"]');
  const key = await target.getAttribute("data-date");
  await target.click();
  await expect(target).toHaveClass(/in-office/);
  for (let step = 0; step < 6; step++) await waitForAnchor(page, 52, 0);
  await expect(page.locator(`[data-date="${key}"]`)).toHaveCount(0);
  await page.locator("#today").click();
  await expect(page.locator(`[data-date="${key}"]`)).toHaveClass(/in-office/);
  const currentYear = new Date().getFullYear();
  const priorSunday = new Date(currentYear, 0, 1, 12);
  priorSunday.setDate(priorSunday.getDate() - priorSunday.getDay());
  const sunday = `${priorSunday.getFullYear()}-${String(priorSunday.getMonth() + 1).padStart(2, "0")}-${String(priorSunday.getDate()).padStart(2, "0")}`;
  for (let step = 0; step < 6 && await page.locator(`[data-week="${sunday}"]`).count() === 0; step++) {
    await waitForAnchor(page, 2, 0);
  }
  await expect(page.locator(`[data-week="${sunday}"]`)).toHaveCount(1);
  await page.locator("#calendar-scroll").evaluate((scroll, week) => {
    const rows = [...scroll.querySelectorAll<HTMLTableRowElement>("tbody tr")];
    scroll.scrollTop = rows.findIndex((row) => row.dataset.week === week) * 66;
  }, sunday);
  await expect(page.locator("#year-title")).toHaveText(String(priorSunday.getFullYear()));
});

test("resizing preserves the visible date and errors cannot push the footer outside the window", async ({ page }) => {
  await openCalendar(page);
  await waitForAnchor(page, 52, 9);
  const week = await page.locator("#calendar-body tr").nth(24).getAttribute("data-week");
  await page.setViewportSize({ width: 1440, height: 2400 });
  await expect.poll(() => page.locator("#calendar-body tr").count()).toBeGreaterThan(64);
  expect(await page.locator("#calendar-body tr").nth(24).getAttribute("data-week")).toBe(week);
  await page.setViewportSize({ width: 780, height: 672 });
  await expect(page.locator("#calendar-body tr")).toHaveCount(64);
  expect(await page.locator("#calendar-body tr").nth(24).getAttribute("data-week")).toBe(week);
  await page.evaluate(() => {
    const error = document.getElementById("error")!;
    document.getElementById("error-text")!.textContent = "A very long permission failure at /a/long/path. ".repeat(30);
    error.hidden = false;
  });
  const bottom = await page.locator(".storage-footer").evaluate((footer) => footer.getBoundingClientRect().bottom);
  expect(bottom).toBeLessThanOrEqual(672);
});

test("selects one checkbox-style option, applies all states, and resets with right mouse button", async ({ page }) => {
  await openCalendar(page);
  await expect(page.getByRole("radio", { name: "In office", exact: true })).toBeChecked();
  const date = page.locator('[aria-current="date"]');
  for (const [label, status] of [
    ["In office", "in-office"], ["Plan in", "plan-in-office"],
    ["Plan out", "plan-not-in-office"], ["Not in office", "not-in-office"],
  ]) {
    await page.getByRole("radio", { name: label, exact: true }).check();
    await expect(page.locator('input[name="attendance-state"]:checked')).toHaveCount(1);
    await date.click();
    await expect(date).toHaveClass(new RegExp(`(?:^|\\s)${status}(?:\\s|$)`));
    await date.click();
    await expect(date).toHaveClass(new RegExp(`(?:^|\\s)${status}(?:\\s|$)`));
  }
  await page.getByRole("radio", { name: "Plan in", exact: true }).check();
  await date.click();
  await expect(date).toHaveClass(/\bplan-in-office\b/);
  await date.click({ button: "right" });
  await expect(date).toHaveClass(/(?:^|\s)not-in-office(?:\s|$)/);
  await expect(page.getByRole("radio", { name: "Plan in", exact: true })).toBeChecked();
});

test("changes the radio group and applies/reset states with native keyboard activation", async ({ page }) => {
  await openCalendar(page);
  await page.getByRole("radio", { name: "In office", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("radio", { name: "Plan in", exact: true })).toBeChecked();
  const date = page.locator('[aria-current="date"]');
  await date.focus();
  await page.keyboard.press("Enter");
  await expect(date).toHaveClass(/\bplan-in-office\b/);
  await page.getByRole("radio", { name: "Not in office", exact: true }).focus();
  await page.keyboard.press("Space");
  await expect(page.getByRole("radio", { name: "Not in office", exact: true })).toBeChecked();
  await date.focus();
  await page.keyboard.press("Space");
  await expect(date).toHaveClass(/(?:^|\s)not-in-office(?:\s|$)/);
});
