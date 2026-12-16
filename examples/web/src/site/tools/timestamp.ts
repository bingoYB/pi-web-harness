/** Unix timestamps and dates, in a time zone the user picks. */

export const ZONES = [
  "local",
  "UTC",
  "Asia/Shanghai",
  "Asia/Tokyo",
  "Europe/London",
  "America/New_York",
  "America/Los_Angeles",
] as const;
export type Zone = (typeof ZONES)[number];

export type TimestampResult =
  | {
      ok: true;
      /** Milliseconds since 1970-01-01T00:00:00Z. */
      ms: number;
      /** How the input was read: seconds, milliseconds or a date. */
      read: "seconds" | "milliseconds" | "date";
      seconds: string;
      milliseconds: string;
      iso: string;
      zoned: string;
      zone: string;
    }
  | { ok: false; problem: "empty" | "invalid" };

/**
 * Read `input` as a number of seconds or milliseconds, or as a date string,
 * and show it in `zone`. A number of 11 digits or more is milliseconds: in
 * seconds that would be after the year 5000.
 */
export function convertTimestamp(
  input: string,
  zone: Zone,
  locale: string,
): TimestampResult {
  const text = input.trim();
  if (!text) return { ok: false, problem: "empty" };
  let ms: number;
  let read: "seconds" | "milliseconds" | "date";
  if (/^-?\d+(\.\d+)?$/.test(text)) {
    const value = Number(text);
    read = Math.abs(value) >= 1e11 ? "milliseconds" : "seconds";
    ms = read === "seconds" ? value * 1000 : value;
  } else {
    ms = Date.parse(text);
    read = "date";
  }
  const date = new Date(ms);
  if (!Number.isFinite(ms) || Number.isNaN(date.getTime()))
    return { ok: false, problem: "invalid" };
  const timeZone = zone === "local" ? undefined : zone;
  const format = new Intl.DateTimeFormat(locale, {
    timeZone,
    dateStyle: "full",
    timeStyle: "long",
  });
  return {
    ok: true,
    ms,
    read,
    seconds: String(Math.floor(ms / 1000)),
    milliseconds: String(Math.round(ms)),
    iso: date.toISOString(),
    zoned: format.format(date),
    zone: format.resolvedOptions().timeZone,
  };
}
