// AWS bills by UTC day. Days are written YYYY-MM-DD everywhere in this feature.

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

export const dayOf = (at: number): string => new Date(at).toISOString().slice(0, 10);
export const dayStart = (day: string): number => Date.parse(`${day}T00:00:00Z`);
export const addDays = (day: string, count: number): string => dayOf(dayStart(day) + count * DAY_MS);
export const monthOf = (day: string): string => day.slice(0, 7);
export const firstOfMonth = (day: string): string => `${monthOf(day)}-01`;

/** The first day of the month `count` months after the day's month. */
export function monthStart(day: string, count = 0): string {
  const [year, month] = day.split("-").map(Number);
  return new Date(Date.UTC(year, month - 1 + count, 1)).toISOString().slice(0, 10);
}

/** Every day from the first up to, not including, the second. */
export function daysBetween(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day < to; day = addDays(day, 1)) days.push(day);
  return days;
}

/**
 * The last day whose bill is complete in what was read at `readAt`. AWS updates billing data up to three times a day
 * and can be a day behind, so a day counts as complete once it ended a full day before the reading.
 */
export const settledThrough = (readAt: number): string => dayOf(readAt - 2 * DAY_MS);
