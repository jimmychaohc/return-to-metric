import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";

// A test-only IPC fixture: layout runs in WebKit, while Rust tests cover real disk writes.
async function openCalendar(page: Page, isIos = false) {
  await page.addInitScript((isIos) => {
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
              isIos,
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
            const date = new Date(Number(args.year), Number(args.month) - 1, Number(args.day), 12);
            const defaultState = [0, 6].includes(date.getDay()) ? "not-in-office" : "in-office";
            if (args.status === defaultState) days.delete(key);
            else days.set(key, String(args.status));
          }
          return 1;
        },
      },
    });
  }, isIos);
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

for (const isIos of [false, true]) {
  test(`preserves bounded rows and fractional anchoring in both directions (${isIos ? "iOS" : "desktop"})`, async ({ page }) => {
    await openCalendar(page, isIos);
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
}

test("uses the Sunday year across New Year and preserves edited dates after offloading their rows", async ({ page }) => {
  await openCalendar(page);
  const target = page.locator('[aria-current="date"]');
  const key = await target.getAttribute("data-date");
  await page.getByRole("radio", { name: "Plan not in office", exact: true }).check();
  await target.click();
  await expect(target).toHaveClass(/plan-not-in-office/);
  for (let step = 0; step < 6; step++) await waitForAnchor(page, 52, 0);
  await expect(page.locator(`[data-date="${key}"]`)).toHaveCount(0);
  await page.locator("#today").click();
  await expect(page.locator(`[data-date="${key}"]`)).toHaveClass(/plan-not-in-office/);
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
    ["In office", "in-office"], ["Plan not in office", "plan-not-in-office"], ["Not in office", "not-in-office"],
  ]) {
    await page.getByRole("radio", { name: label, exact: true }).check();
    await expect(page.locator('input[name="attendance-state"]:checked')).toHaveCount(1);
    await date.click();
    await expect(date).toHaveClass(new RegExp(`(?:^|\\s)${status}(?:\\s|$)`));
    await date.click();
    await expect(date).toHaveClass(new RegExp(`(?:^|\\s)${status}(?:\\s|$)`));
  }
  await page.getByRole("radio", { name: "Plan not in office", exact: true }).check();
  await date.click();
  await expect(date).toHaveClass(/\bplan-not-in-office\b/);
  await date.click({ button: "right" });
  const weekend = [0, 6].includes(new Date().getDay());
  await expect(date).toHaveClass(new RegExp(`(?:^|\\s)${weekend ? "not-in-office" : "in-office"}(?:\\s|$)`));
  await expect(page.getByRole("radio", { name: "Plan not in office", exact: true })).toBeChecked();
});

test("changes the radio group and applies/reset states with native keyboard activation", async ({ page }) => {
  await openCalendar(page);
  await page.getByRole("radio", { name: "In office", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("radio", { name: "Plan not in office", exact: true })).toBeChecked();
  const date = page.locator('[aria-current="date"]');
  await date.focus();
  await page.keyboard.press("Enter");
  await expect(date).toHaveClass(/\bplan-not-in-office\b/);
  await page.getByRole("radio", { name: "Not in office", exact: true }).focus();
  await page.keyboard.press("Space");
  await expect(page.getByRole("radio", { name: "Not in office", exact: true })).toBeChecked();
  await date.focus();
  await page.keyboard.press("Space");
  await expect(date).toHaveClass(/(?:^|\s)not-in-office(?:\s|$)/);
});

test("displays white weekdays and red weekends with five-day default stats, and counts white weekend overrides", async ({ page }, testInfo) => {
  await openCalendar(page);
  const topRow = page.locator("#calendar-body tr").nth(24);
  await expect(topRow.locator(".weekly-stat")).toHaveText("5.0");
  await expect(topRow.locator(".weekly-stat")).not.toHaveClass(/below-target/);
  const cells = topRow.locator(".date-cell");
  const weekend = cells.nth(0);
  const weekday = cells.nth(1);
  await expect(weekend).toHaveClass(/(?:^|\s)not-in-office(?:\s|$)/);
  await expect(weekday).toHaveClass(/(?:^|\s)in-office(?:\s|$)/);
  expect(await weekday.evaluate((button) => getComputedStyle(button).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
  expect(await weekend.evaluate((button) => getComputedStyle(button).backgroundColor)).toBe("rgb(233, 200, 197)");
  await weekend.click();
  await expect(topRow.locator(".weekly-stat")).toHaveText("5.1");
  await expect(weekend).toHaveClass(/(?:^|\s)in-office(?:\s|$)/);
  await weekend.click({ button: "right" });
  await expect(topRow.locator(".weekly-stat")).toHaveText("5.0");
  await page.getByRole("radio", { name: "Plan not in office", exact: true }).check();
  await weekday.click();
  await expect(weekday).toHaveClass(/(?:^|\s)plan-not-in-office(?:\s|$)/);
  expect(await weekday.evaluate((button) => getComputedStyle(button).backgroundColor)).toBe("rgb(238, 212, 178)");
  await page.screenshot({ path: testInfo.outputPath("three-state-calendar-WebKit.png") });
  await weekday.click({ button: "right" });
  await expect(weekday).toHaveClass(/(?:^|\s)in-office(?:\s|$)/);
});

test.describe("touch-sized calendar", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 375, height: 667 } });

  test("fits narrow portrait and landscape screens with accessible policy disclosure and no horizontal or outer scroll", async ({ page }, testInfo) => {
    await openCalendar(page, true);
    const initialWeek = await page.locator("#calendar-body tr").nth(24).getAttribute("data-week");
    for (const size of [{ width: 320, height: 568 }, { width: 375, height: 667 }, { width: 393, height: 852 }, { width: 852, height: 393 }]) {
      await page.setViewportSize(size);
      await expect(page.locator("#policy-form")).toBeHidden();
      await expect(page.locator(".weekday-short").first()).toBeVisible();
      await expect(page.locator(".calendar-help")).toBeHidden();
      expect(await page.getByRole("columnheader", { name: "Office days per week" }).innerText()).toBe("~");
      expect(await page.getByRole("columnheader", { name: "Month", exact: true }).innerText()).toBe("");
      await expect(page.locator(".heading-short")).toBeVisible();
      await expect(page.locator(".month-heading .heading-full")).toBeHidden();
      const controls = await page.locator("#year-title, #today, .state-selector label, #restore-defaults").evaluateAll((controls) =>
        controls.map((control) => {
          const rect = control.getBoundingClientRect();
          return { top: rect.top, bottom: rect.bottom, right: rect.right };
        }));
      expect(Math.max(...controls.map((c) => c.top))).toBeLessThan(Math.min(...controls.map((c) => c.bottom)));
      expect(Math.max(...controls.map((c) => c.right))).toBeLessThanOrEqual(size.width);
      for (const expanded of [false, true]) {
        if (expanded) await page.locator("#policy-toggle").tap();
        await expect(page.locator("#policy-toggle")).toHaveAttribute("aria-expanded", String(expanded));
        const metrics = await page.evaluate(() => {
          const scroll = document.getElementById("calendar-scroll")!;
          return {
            outerHeight: document.documentElement.scrollHeight, height: innerHeight,
            outerWidth: document.documentElement.scrollWidth, width: innerWidth,
            footer: document.querySelector(".storage-footer")!.getBoundingClientRect().bottom,
            calendar: scroll.clientHeight, calendarWidth: scroll.clientWidth, contentWidth: scroll.scrollWidth,
          };
        });
        expect(metrics.outerHeight).toBeLessThanOrEqual(metrics.height);
        expect(metrics.outerWidth).toBeLessThanOrEqual(metrics.width);
        expect(metrics.footer).toBeLessThanOrEqual(metrics.height);
        expect(metrics.calendar).toBeGreaterThanOrEqual(90);
        expect(metrics.contentWidth).toBeLessThanOrEqual(metrics.calendarWidth);
        if (expanded) await page.locator("#policy-toggle").tap();
      }
      await expect(page.locator("#calendar-body tr").nth(24)).toHaveAttribute("data-week", initialWeek!);
    }
    await page.setViewportSize({ width: 393, height: 852 });
    await page.screenshot({ path: testInfo.outputPath("iOS-size-WebKit.png") });
  });

  test("tap applies and tap again resets weekdays and weekends, while Restore remains explicit", async ({ page }) => {
    await openCalendar(page, true);
    const cells = page.locator("#calendar-body tr").nth(24).locator(".date-cell");
    await page.getByRole("radio", { name: "Plan not in office", exact: true }).tap();
    for (const [index, state] of [[0, "not-in-office"], [1, "in-office"]] as const) {
      await cells.nth(index).tap();
      await expect(cells.nth(index)).toHaveClass(/plan-not-in-office/);
      await expect(cells.nth(index)).toHaveAccessibleName(/Activate to restore default/);
      await page.waitForTimeout(700);
      await cells.nth(index).tap();
      await expect(cells.nth(index)).toHaveClass(new RegExp(`(?:^|\\s)${state}(?:\\s|$)`));
      await cells.nth(index).tap();
      await expect(cells.nth(index)).toHaveClass(/plan-not-in-office/);
    }
    await page.getByRole("radio", { name: "Not in office", exact: true }).tap();
    await cells.nth(1).tap();
    await expect(cells.nth(1)).toHaveClass(/(?:^|\s)not-in-office(?:\s|$)/);
    await page.getByRole("button", { name: "Restore defaults", exact: true }).tap();
    await expect(page.locator("#restore-defaults")).toHaveAttribute("aria-pressed", "true");
    await cells.nth(0).tap();
    await cells.nth(1).tap();
    await cells.nth(1).tap();
    await expect(cells.nth(0)).toHaveClass(/(?:^|\s)not-in-office(?:\s|$)/);
    await expect(cells.nth(1)).toHaveClass(/(?:^|\s)in-office(?:\s|$)/);
    await page.getByRole("radio", { name: "Plan not in office", exact: true }).tap();
    await expect(page.locator("#restore-defaults")).toHaveAttribute("aria-pressed", "false");
    await cells.nth(1).tap();
    await expect(cells.nth(1)).toHaveClass(/plan-not-in-office/);
    await waitForAnchor(page, 52);
    await expect(page.locator("#calendar-body tr")).toHaveCount(64);
  });

  test("holding has no reset action and keyboard activation uses the same iOS toggle", async ({ page }) => {
    await openCalendar(page, true);
    const date = page.locator("#calendar-body tr").nth(24).locator(".date-cell").nth(1);
    await page.getByRole("radio", { name: "Plan not in office", exact: true }).tap();
    await date.tap();
    await expect(date).toHaveClass(/plan-not-in-office/);
    const touch = { pointerType: "touch", pointerId: 1, isPrimary: true, clientX: 50, clientY: 50 };
    await date.dispatchEvent("pointerdown", touch);
    await page.waitForTimeout(750);
    await expect(date).toHaveClass(/plan-not-in-office/);
    await date.dispatchEvent("pointercancel", touch);
    await date.focus();
    await page.keyboard.press("Enter");
    await expect(date).toHaveClass(/(?:^|\s)in-office(?:\s|$)/);
    await date.focus();
    await page.keyboard.press("Space");
    await expect(date).toHaveClass(/plan-not-in-office/);
    await page.getByRole("radio", { name: "In office", exact: true }).tap();
    await date.tap();
    await date.tap();
    await expect(date).toHaveClass(/(?:^|\s)in-office(?:\s|$)/);
  });

  test("keeps iOS page scale at one on double taps and policy input focus", async ({ page }) => {
    await openCalendar(page, true);
    const scale = () => page.evaluate(() => window.visualViewport!.scale);
    expect(await scale()).toBe(1);
    await page.locator("#year-title").dblclick();
    expect(await scale()).toBe(1);
    await page.locator("#policy-toggle").tap();
    for (const id of ["window", "dropped", "target"]) {
      const input = page.locator(`#${id}`);
      expect(await input.evaluate((element) => parseFloat(getComputedStyle(element).fontSize))).toBeGreaterThanOrEqual(16);
      await input.tap();
      expect(await scale()).toBe(1);
    }
    expect(await page.locator("#app").evaluate((app) => getComputedStyle(app).touchAction)).toBe("pan-x pan-y");
  });

  test("defers a finger-down handoff, rejects its release click, and accepts an immediate new tap", async ({ page }) => {
    await openCalendar(page, true);
    await page.getByRole("radio", { name: "Plan not in office", exact: true }).tap();
    const scroll = page.locator("#calendar-scroll");
    const before = await page.locator("#calendar-body tr").first().getAttribute("data-week");
    await scroll.evaluate((calendar) => {
      const button = calendar.querySelector<HTMLButtonElement>('[aria-current="date"]')!;
      const point = { identifier: 1, clientX: 100, clientY: 300 };
      const touch = new Event("touchstart", { bubbles: true });
      Object.assign(touch, { touches: [point], changedTouches: [point] });
      button.dispatchEvent(touch);
      button.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, pointerType: "touch" }));
      calendar.scrollTop = 52 * 66 + 7;
      calendar.dispatchEvent(new Event("scroll"));
    });
    await page.waitForTimeout(100);
    await expect(page.locator("#calendar-body tr").first()).toHaveAttribute("data-week", before!);
    await scroll.evaluate((calendar) => {
      const button = calendar.querySelector<HTMLButtonElement>('[aria-current="date"]')!;
      const point = { identifier: 1, clientX: 100, clientY: 500 };
      const touch = new Event("touchend", { bubbles: true });
      Object.assign(touch, { touches: [], changedTouches: [point] });
      button.dispatchEvent(touch);
    });
    await expect.poll(() => scroll.evaluate((calendar) => calendar.scrollTop)).toBe(24 * 66 + 7);
    const date = page.locator("#calendar-body tr").nth(24).locator(".date-cell").nth(1);
    await date.dispatchEvent("click", { detail: 1 });
    await expect(page.locator(".date-cell.plan-not-in-office")).toHaveCount(0);
    await date.tap();
    await expect(date).toHaveClass(/plan-not-in-office/);
    await date.tap();
    await expect(page.locator(".date-cell.plan-not-in-office")).toHaveCount(0);
    expect(await date.evaluate((button) => getComputedStyle(button).boxShadow)).toBe("none");
  });
});
