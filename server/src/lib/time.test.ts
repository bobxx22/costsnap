import { describe, expect, it } from "vitest";
import {
  InvalidReceiptTimeError,
  calendarDaysBetween,
  isValidTimeZone,
  localDateOf,
  localDayBoundsMs,
  localTimeOf,
  localToUtcMs,
  receiptTimes,
  zoneOffsetMs,
} from "./time";

const utc = (iso: string) => Date.parse(iso);
const HOUR = 3_600_000;

describe("receipt time to UTC", () => {
  it("reads the same wall-clock time differently in Kyiv, Lisbon and New York", () => {
    expect(localToUtcMs("2026-12-10", "21:53", "Europe/Kyiv")).toBe(utc("2026-12-10T19:53:00Z"));
    expect(localToUtcMs("2026-12-10", "21:53", "Europe/Lisbon")).toBe(utc("2026-12-10T21:53:00Z"));
    // Evening in New York is already the next day in UTC.
    expect(localToUtcMs("2026-12-10", "21:53", "America/New_York")).toBe(utc("2026-12-11T02:53:00Z"));
  });

  it("applies summer time", () => {
    expect(localToUtcMs("2026-07-10", "21:53", "Europe/Kyiv")).toBe(utc("2026-07-10T18:53:00Z"));
    expect(localToUtcMs("2026-07-10", "21:53", "Europe/Lisbon")).toBe(utc("2026-07-10T20:53:00Z"));
    expect(localToUtcMs("2026-07-10", "21:53", "America/New_York")).toBe(utc("2026-07-11T01:53:00Z"));
  });

  it("handles the hour skipped in spring: Kyiv 29 Mar 2026, 03:00 -> 04:00", () => {
    expect(localToUtcMs("2026-03-29", "02:59", "Europe/Kyiv")).toBe(utc("2026-03-29T00:59:00Z"));
    // 03:30 never happens; read as a clock not yet moved forward would show it, i.e. 04:30 summer time.
    expect(localToUtcMs("2026-03-29", "03:30", "Europe/Kyiv")).toBe(utc("2026-03-29T01:30:00Z"));
    expect(localToUtcMs("2026-03-29", "04:30", "Europe/Kyiv")).toBe(utc("2026-03-29T01:30:00Z"));
    expect(localToUtcMs("2026-03-29", "12:00", "Europe/Kyiv")).toBe(utc("2026-03-29T09:00:00Z"));
  });

  it("handles the hour repeated in autumn: the earlier instant wins", () => {
    // Kyiv, 25 Oct 2026: 04:00 summer time -> 03:00 winter time, so 03:30 happens at 00:30Z and 01:30Z.
    expect(localToUtcMs("2026-10-25", "03:30", "Europe/Kyiv")).toBe(utc("2026-10-25T00:30:00Z"));
    expect(localToUtcMs("2026-10-25", "04:30", "Europe/Kyiv")).toBe(utc("2026-10-25T02:30:00Z"));
    // Lisbon, same night: 01:30 happens at 00:30Z (summer) and 01:30Z (winter).
    expect(localToUtcMs("2026-10-25", "01:30", "Europe/Lisbon")).toBe(utc("2026-10-25T00:30:00Z"));
    // New York, 1 Nov 2026: 01:30 happens at 05:30Z (EDT) and 06:30Z (EST).
    expect(localToUtcMs("2026-11-01", "01:30", "America/New_York")).toBe(utc("2026-11-01T05:30:00Z"));
  });

  it("handles the spring gap in Lisbon and New York", () => {
    expect(localToUtcMs("2026-03-29", "01:30", "Europe/Lisbon")).toBe(utc("2026-03-29T01:30:00Z"));
    expect(localToUtcMs("2026-03-08", "02:30", "America/New_York")).toBe(utc("2026-03-08T07:30:00Z"));
    expect(localToUtcMs("2026-03-08", "01:59", "America/New_York")).toBe(utc("2026-03-08T06:59:00Z"));
  });

  it("gives local day bounds of 23 and 25 hours on the change days", () => {
    const spring = localDayBoundsMs("2026-03-29", "Europe/Kyiv");
    expect(spring).toEqual({ startMs: utc("2026-03-28T22:00:00Z"), endMs: utc("2026-03-29T21:00:00Z") });
    expect((spring.endMs - spring.startMs) / HOUR).toBe(23);
    const autumn = localDayBoundsMs("2026-10-25", "Europe/Kyiv");
    expect((autumn.endMs - autumn.startMs) / HOUR).toBe(25);
    const ny = localDayBoundsMs("2026-11-01", "America/New_York");
    expect(ny).toEqual({ startMs: utc("2026-11-01T04:00:00Z"), endMs: utc("2026-11-02T05:00:00Z") });
    expect(localDayBoundsMs("2026-12-10", "Europe/Lisbon")).toEqual({
      startMs: utc("2026-12-10T00:00:00Z"),
      endMs: utc("2026-12-11T00:00:00Z"),
    });
  });

  it("returns no instant for a receipt without a time, but still its local day", () => {
    const r = receiptTimes({ date: "2026-12-10", time: null, timeZone: "Europe/Kyiv" });
    expect(r.at).toBeNull();
    expect(r.day).toEqual({ startMs: utc("2026-12-09T22:00:00Z"), endMs: utc("2026-12-10T22:00:00Z") });
    expect(receiptTimes({ date: "2026-12-10", time: "21:53", timeZone: "Europe/Kyiv" }).at).toBe(utc("2026-12-10T19:53:00Z"));
  });

  it("refuses an unknown zone, an impossible date and a bad time with a typed error", () => {
    expect(isValidTimeZone("Europe/Kyiv")).toBe(true);
    expect(isValidTimeZone("Europe/Kiev")).toBe(true);
    expect(isValidTimeZone("Mars/Olympus_Mons")).toBe(false);
    expect(isValidTimeZone("")).toBe(false);
    const zone = (() => {
      try {
        localToUtcMs("2026-12-10", "21:53", "Mars/Olympus_Mons");
      } catch (err) {
        return err;
      }
    })();
    expect(zone).toBeInstanceOf(InvalidReceiptTimeError);
    expect((zone as InvalidReceiptTimeError).field).toBe("timeZone");
    expect(() => localToUtcMs("2026-02-30", "12:00", "Europe/Kyiv")).toThrow(InvalidReceiptTimeError);
    expect(() => localToUtcMs("2026-12-10", "24:00", "Europe/Kyiv")).toThrow(InvalidReceiptTimeError);
    expect(() => localToUtcMs("10.12.2026", "12:00", "Europe/Kyiv")).toThrow(InvalidReceiptTimeError);
    expect(() => localDayBoundsMs("2026-12-10", "Not/AZone")).toThrow(InvalidReceiptTimeError);
  });
});

describe("UTC to local", () => {
  it("gives the local date and time of an instant", () => {
    expect(localDateOf(utc("2026-12-11T02:53:00Z"), "America/New_York")).toBe("2026-12-10");
    expect(localTimeOf(utc("2026-12-11T02:53:00Z"), "America/New_York")).toBe("21:53");
    expect(localTimeOf(utc("2026-12-10T22:05:00Z"), "Europe/Kyiv")).toBe("00:05");
    expect(localDateOf(utc("2026-12-10T22:05:00Z"), "Europe/Kyiv")).toBe("2026-12-11");
  });

  it("gives zone offsets that follow daylight saving", () => {
    expect(zoneOffsetMs(utc("2026-12-10T12:00:00Z"), "Europe/Kyiv")).toBe(2 * HOUR);
    expect(zoneOffsetMs(utc("2026-07-10T12:00:00Z"), "Europe/Kyiv")).toBe(3 * HOUR);
    expect(zoneOffsetMs(utc("2026-07-10T12:00:00Z"), "America/New_York")).toBe(-4 * HOUR);
  });

  it("counts calendar days between local dates", () => {
    expect(calendarDaysBetween("2026-12-10", "2026-12-12")).toBe(2);
    expect(calendarDaysBetween("2026-12-10", "2026-12-09")).toBe(-1);
    expect(calendarDaysBetween("2026-03-28", "2026-03-30")).toBe(2);
    expect(calendarDaysBetween("2026-12-31", "2027-01-01")).toBe(1);
  });
});
