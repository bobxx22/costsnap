/**
 * Receipt time: the local date and time printed on a receipt, in the receipt's IANA zone, to UTC and back.
 * Uses Intl only, so daylight saving changes come from the runtime's time zone data.
 *
 * Wall times that happen twice (the hour repeated when clocks go back) resolve to the earlier instant;
 * wall times that never happen (the hour skipped when clocks go forward) move forward by the skipped
 * length, as a clock that was not changed yet would show them. This is the "compatible" rule of Temporal.
 */

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

export type ReceiptTimeField = "date" | "time" | "timeZone";

export class InvalidReceiptTimeError extends Error {
  constructor(
    readonly field: ReceiptTimeField,
    message: string,
  ) {
    super(message);
    this.name = "InvalidReceiptTimeError";
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (f) return f;
  try {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    throw new InvalidReceiptTimeError("timeZone", "Unknown time zone");
  }
  if (formatters.size > 1000) formatters.clear();
  formatters.set(zone, f);
  return f;
}

export function isValidTimeZone(zone: string): boolean {
  if (!zone || zone.length > 64) return false;
  try {
    formatter(zone);
    return true;
  } catch {
    return false;
  }
}

interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

function wallClock(utcMs: number, zone: string): WallClock {
  const parts = formatter(zone).formatToParts(new Date(utcMs));
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute"), second: get("second") };
}

/** The zone's offset from UTC at an instant, in ms (Kyiv in winter: +7_200_000). */
export function zoneOffsetMs(utcMs: number, zone: string): number {
  const w = wallClock(utcMs, zone);
  return Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second) - Math.floor(utcMs / 1000) * 1000;
}

/** A wall time (as if it were UTC, in ms) in the zone, to the UTC instant. See the module note for DST. */
function wallToUtc(wall: number, zone: string): number {
  const before = zoneOffsetMs(wall - DAY, zone);
  const after = zoneOffsetMs(wall + DAY, zone);
  const valid = [wall - before, wall - after].filter((t) => t + zoneOffsetMs(t, zone) === wall);
  if (valid.length > 0) return Math.min(...valid);
  return wall - before;
}

function parseDate(date: string): { year: number; month: number; day: number } {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (m) {
    const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const check = new Date(Date.UTC(year, month - 1, day));
    if (year >= 1970 && check.getUTCMonth() === month - 1 && check.getUTCDate() === day) return { year, month, day };
  }
  throw new InvalidReceiptTimeError("date", "The date must be a real day as YYYY-MM-DD");
}

function parseTime(time: string): { hour: number; minute: number } {
  const m = /^(\d{2}):(\d{2})$/.exec(time);
  if (m && Number(m[1]) <= 23 && Number(m[2]) <= 59) return { hour: Number(m[1]), minute: Number(m[2]) };
  throw new InvalidReceiptTimeError("time", "The time must be HH:MM, 00:00 to 23:59");
}

/** The UTC instant of a local date and time ("YYYY-MM-DD", "HH:MM") in an IANA zone, in ms. */
export function localToUtcMs(date: string, time: string, zone: string): number {
  const d = parseDate(date);
  const t = parseTime(time);
  formatter(zone);
  return wallToUtc(Date.UTC(d.year, d.month - 1, d.day, t.hour, t.minute), zone);
}

/** The local calendar day in UTC: [startMs, endMs). 23 or 25 hours long on days the clocks change. */
export function localDayBoundsMs(date: string, zone: string): { startMs: number; endMs: number } {
  const d = parseDate(date);
  formatter(zone);
  const midnight = Date.UTC(d.year, d.month - 1, d.day);
  return { startMs: wallToUtc(midnight, zone), endMs: wallToUtc(midnight + DAY, zone) };
}

/** The receipt's instant (null when it prints no time) and its local day, both in UTC ms. */
export function receiptTimes(receipt: { date: string; time: string | null; timeZone: string }): {
  at: number | null;
  day: { startMs: number; endMs: number };
} {
  const day = localDayBoundsMs(receipt.date, receipt.timeZone);
  const at = receipt.time === null ? null : localToUtcMs(receipt.date, receipt.time, receipt.timeZone);
  return { at, day };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** The local date "YYYY-MM-DD" of an instant in the zone. */
export function localDateOf(utcMs: number, zone: string): string {
  const w = wallClock(utcMs, zone);
  return `${w.year}-${pad(w.month)}-${pad(w.day)}`;
}

/** The local time "HH:MM" of an instant in the zone. */
export function localTimeOf(utcMs: number, zone: string): string {
  const w = wallClock(utcMs, zone);
  return `${pad(w.hour)}:${pad(w.minute)}`;
}

/** Calendar days from one "YYYY-MM-DD" to another: 1 when `to` is the next day, -1 the day before. */
export function calendarDaysBetween(from: string, to: string): number {
  const a = parseDate(from);
  const b = parseDate(to);
  return Math.round((Date.UTC(b.year, b.month - 1, b.day) - Date.UTC(a.year, a.month - 1, a.day)) / DAY);
}
