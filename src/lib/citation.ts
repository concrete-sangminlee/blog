/**
 * "이 글 인용하기": a BibTeX entry and a plain reference for a post, so a
 * reader can cite it in a paper or report. Framework-free, unit-tested.
 */

export interface CitationInput {
  /** Post id (URL slug), e.g. "beam-deflection". */
  id: string;
  title: string;
  url: string;
  published: Date;
  updated?: Date | undefined;
  author: { family: string; given: string; korean?: string };
  siteName: string;
  timeZone: string;
}

function ymd(date: Date, timeZone: string): { year: string; month: string; day: string } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  return { year: parts["year"] ?? "", month: parts["month"] ?? "", day: parts["day"] ?? "" };
}

/** Escape the characters BibTeX treats specially; braces keep the title's case. */
export function bibtexEscape(text: string): string {
  return text.replace(/[\\{}]/g, (c) => `\\${c}`).replace(/([&%$#_])/g, "\\$1").replace(/~/g, "\\textasciitilde{}").replace(/\^/g, "\\textasciicircum{}");
}

/** A citation key: familyname + year + an ASCII form of the slug. */
export function citationKey(input: CitationInput): string {
  const { year } = ymd(input.published, input.timeZone);
  const slug = input.id.normalize("NFKD").replace(/[^a-zA-Z0-9]+/g, "").toLowerCase().slice(0, 24);
  return `${input.author.family.toLowerCase().replace(/[^a-z]/g, "")}${year}${slug || "post"}`;
}

export function bibtex(input: CitationInput): string {
  const { year, month, day } = ymd(input.published, input.timeZone);
  const updated = input.updated && ymd(input.updated, input.timeZone);
  const fields: [string, string][] = [
    ["author", `${input.author.family}, ${input.author.given}`],
    ["title", `{${bibtexEscape(input.title)}}`],
    ["howpublished", `\\url{${input.url}}`],
    ["year", year],
    ["month", month],
    ["day", day],
    // Not `urldate`: that is the day the reader opened the page.
    ["note", bibtexEscape(input.siteName) + (updated ? `, updated ${updated.year}-${updated.month}-${updated.day}` : "")],
  ];
  const body = fields.map(([k, v]) => `  ${k} = {${v}}`).join(",\n");
  return `@misc{${citationKey(input)},\n${body}\n}`;
}

/** A plain reference, close to APA: 이상민 (2026). 제목. 사이트. URL */
export function plainCitation(input: CitationInput): string {
  const { year } = ymd(input.published, input.timeZone);
  const name = input.author.korean ?? `${input.author.family}, ${input.author.given.charAt(0)}.`;
  return `${name} (${year}). ${input.title}. ${input.siteName}. ${input.url}`;
}
