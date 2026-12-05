/**
 * The presentation zone of GrovBase (hotfix 05.12.2026).
 *
 * The database, the API, billing, Stripe and Meta keep UTC. A moment is turned
 * into Warsaw wall-clock time only where a person reads it, and day / month
 * boundaries ("today", "this month") are Warsaw midnights. The zone name — never
 * a fixed "+1" — lets the ICU data handle summer time (CEST, UTC+2) and winter
 * time (CET, UTC+1), including the change-over nights.
 */
export const APP_TIME_ZONE = "Europe/Warsaw";

type Parts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

const partsFormatter = new Intl.DateTimeFormat("en-US", {
  timeZone: APP_TIME_ZONE,
  year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", second: "2-digit",
  hourCycle: "h23",
});

/** Warsaw wall-clock fields of an instant. */
export function warsawParts(date: Date): Parts {
  const p: Record<string, number> = {};
  for (const { type, value } of partsFormatter.formatToParts(date)) {
    if (type !== "literal") p[type] = Number(value);
  }
  return { year: p.year, month: p.month, day: p.day, hour: p.hour % 24, minute: p.minute, second: p.second };
}

/** Offset of Warsaw from UTC at that instant, in ms (3 600 000 in winter, 7 200 000 in summer). */
export function warsawOffsetMs(date: Date): number {
  const p = warsawParts(date);
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** The UTC instant of a Warsaw wall-clock time (used for midnights: never inside a DST gap). */
function warsawWallToInstant(year: number, month: number, day: number): Date {
  const guess = Date.UTC(year, month - 1, day);
  const first = guess - warsawOffsetMs(new Date(guess));
  // Re-read the offset at the answer: the guess may sit on the other side of a change-over.
  return new Date(guess - warsawOffsetMs(new Date(first)));
}

/** Warsaw midnight starting the day that contains `now`. */
export function startOfWarsawDay(now: Date = new Date()): Date {
  const p = warsawParts(now);
  return warsawWallToInstant(p.year, p.month, p.day);
}

/** Warsaw midnight starting the month that contains `now`. */
export function startOfWarsawMonth(now: Date = new Date()): Date {
  const p = warsawParts(now);
  return warsawWallToInstant(p.year, p.month, 1);
}

/** "YYYY-MM-DD" of the Warsaw calendar day an instant falls on (for day buckets). */
export function warsawDayKey(date: Date | string): string {
  const p = warsawParts(typeof date === "string" ? new Date(date) : date);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}
