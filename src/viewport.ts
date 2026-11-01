import { addDays, weekStart } from "./domain";

export const ROW_HEIGHT = 66;
export const HEADER_HEIGHT = 56;
export const OVERSCAN_WEEKS = 24;
const EDGE_WEEKS = 12;

export interface WeekWindow {
  start: Date;
  count: number;
}
export interface WindowShift {
  window: WeekWindow;
  deltaWeeks: number;
}

export function windowSize(viewportHeight: number): number {
  return Math.max(64, visibleWeekCount(viewportHeight) + OVERSCAN_WEEKS * 2);
}
export function visibleWeekCount(viewportHeight: number): number {
  return Math.max(1, Math.ceil(Math.max(0, viewportHeight - HEADER_HEIGHT) / ROW_HEIGHT) + 1);
}
export function centeredWindow(date: Date, viewportHeight: number): WeekWindow {
  return {
    start: addDays(weekStart(date), -OVERSCAN_WEEKS * 7),
    count: windowSize(viewportHeight),
  };
}
export function windowWeeks(window: WeekWindow): Date[][] {
  return Array.from({ length: window.count }, (_, index) => {
    const sunday = addDays(window.start, index * 7);
    return Array.from({ length: 7 }, (_, day) => addDays(sunday, day));
  });
}
export function topWeekIndex(scrollTop: number, count: number): number {
  return Math.min(count - 1, Math.max(0, Math.floor(scrollTop / ROW_HEIGHT)));
}
export function viewingYear(window: WeekWindow, scrollTop: number): number {
  return addDays(window.start, topWeekIndex(scrollTop, window.count) * 7).getFullYear();
}
export function planShift(window: WeekWindow, scrollTop: number, viewportHeight: number): WindowShift | null {
  const top = topWeekIndex(scrollTop, window.count);
  const size = windowSize(viewportHeight);
  const nearEdge = top < EDGE_WEEKS || top + visibleWeekCount(viewportHeight) > window.count - EDGE_WEEKS;
  if (!nearEdge && size === window.count) return null;
  const deltaWeeks = nearEdge ? top - OVERSCAN_WEEKS : 0;
  return {
    window: { start: addDays(window.start, deltaWeeks * 7), count: size },
    deltaWeeks,
  };
}
export function anchoredScrollTop(scrollTop: number, deltaWeeks: number): number {
  return scrollTop - deltaWeeks * ROW_HEIGHT;
}
