import { SITE_TIME_ZONE } from "./dates.ts";

const YEAR = new Intl.DateTimeFormat("ko-KR", { year: "numeric", timeZone: SITE_TIME_ZONE });

/**
 * Group items (newest first) by their year in the site's time zone, in the
 * order the years first appear. A post published at 05:00 KST on 1 January
 * belongs to the new year, although it is still 31 December in UTC.
 */
export function groupByYear<T>(items: readonly T[], dateOf: (item: T) => Date): [year: string, items: T[]][] {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const year = YEAR.format(dateOf(item));
    groups.set(year, [...(groups.get(year) ?? []), item]);
  }
  return [...groups];
}
