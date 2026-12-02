/**
 * Every date on the site is shown in the author's time zone, regardless of
 * the machine that builds it (CI runs in UTC, the author writes in KST).
 */
export const SITE_TIME_ZONE = "Asia/Seoul";

const LONG = new Intl.DateTimeFormat("ko-KR", {
  year: "numeric",
  month: "long",
  day: "numeric",
  timeZone: SITE_TIME_ZONE,
});

const SHORT = new Intl.DateTimeFormat("ko-KR", {
  year: "numeric",
  month: "short",
  day: "numeric",
  timeZone: SITE_TIME_ZONE,
});

/** `2026년 11월 4일` */
export function formatDateLong(date: Date): string {
  return LONG.format(date);
}

/** Card date. In ko-KR, short and long month names render the same. */
export function formatDateShort(date: Date): string {
  return SHORT.format(date);
}

const PARTS = new Intl.DateTimeFormat("en-CA", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
  timeZone: SITE_TIME_ZONE,
  timeZoneName: "longOffset",
});

/**
 * ISO 8601 in the site's time zone with its offset (2026-01-20T08:00:00+09:00),
 * for <time datetime>, JSON-LD, Open Graph and the sitemap. toISOString()
 * gives the same instant in UTC, whose date part is the previous day for
 * anything published before 09:00 KST, unlike the visible date.
 */
export function toSiteIso(date: Date): string {
  const parts = Object.fromEntries(PARTS.formatToParts(date).map((p) => [p.type, p.value]));
  const offset = (parts["timeZoneName"] ?? "GMT").replace(/^GMT$/, "GMT+00:00").replace("GMT", "");
  return `${parts["year"]}-${parts["month"]}-${parts["day"]}T${parts["hour"]}:${parts["minute"]}:${parts["second"]}${offset}`;
}
