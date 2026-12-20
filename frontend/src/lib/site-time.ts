/** The time zone the site shows times in (see i18n/format.ts), and wall-clock times in it. */
export const SITE_TIME_ZONE = "Asia/Seoul";

/** A wall-clock time in the site's time zone; `month` is 1–12. */
export interface WallTime { year: number; month: number; day: number; hour: number; minute: number }

const parts = new Intl.DateTimeFormat("en-US", {
  timeZone: SITE_TIME_ZONE, hourCycle: "h23",
  year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric",
});

export function toWall(date: Date): WallTime {
  const p = Object.fromEntries(parts.formatToParts(date).map((x) => [x.type, x.value]));
  return { year: +p.year, month: +p.month, day: +p.day, hour: +p.hour % 24, minute: +p.minute };
}

const asUtc = (w: WallTime) => Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);

/** The moment a wall-clock time in the site's time zone names. */
export function fromWall(w: WallTime): Date {
  let t = asUtc(w);
  for (let i = 0; i < 2; i++) t = asUtc(w) - (asUtc(toWall(new Date(t))) - t);
  return new Date(t);
}

/** Days in a month (1–12) of a year. */
export const daysIn = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();
