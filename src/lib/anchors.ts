import { maskCode } from "./post-rules.ts";

/**
 * Addresses for numbered equations, figures and tables, so a post can link
 * to "식 (3.14)" with `[식 (3.14)](#eq-3.14)`, to "그림 2" with
 * `[그림 2](#fig-2)` and to "표 2" with `[표 2](#tbl-2)`. The build
 * (rehype-prose, <Figure>) gives the ids and the content check flags links
 * to numbers the post doesn't have.
 */

/** Characters kept in an id; everything else is dropped. */
const UNSAFE = /[^\p{L}\p{N}._-]/gu;

function clean(label: string): string {
  return label
    // TeX's "3.1--2" is drawn with an en dash; both must give one id.
    .replace(/-{2,3}|[–—]/g, "-")
    .trim()
    .replace(/^[([]\s*|\s*[)\]]$/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(UNSAFE, "");
}

/**
 * Id for a display equation numbered with `\tag{…}`, from the tag's TeX
 * ("3.14") or its rendered text ("(3.14)"): `eq-3.14`. Null when nothing
 * usable is left (a tag made only of symbols).
 */
export function equationId(label: string): string | null {
  const id = clean(label);
  return id ? `eq-${id}` : null;
}

const FIGURE_NUMBER = /^\s*(?:그림|Fig(?:ure)?\.?)\s*(\d+(?:[.-]\d+)*)(?:([a-z])|\s*\(([a-z])\))?(?![\p{L}\p{N}])/iu;

/**
 * Id for a figure whose caption starts with its number ("그림 2. …",
 * "Fig. 3-1 …", "그림 1(a)."): `fig-2`, `fig-3-1`, `fig-1a`. Null for an unnumbered caption.
 */
export function figureId(caption: string | undefined): string | null {
  const match = caption?.match(FIGURE_NUMBER);
  return match?.[1] ? `fig-${match[1]}${(match[2] ?? match[3] ?? "").toLowerCase()}` : null;
}

/**
 * Id for a table whose caption, the paragraph right above it, starts with
 * "표 2.", "표 2:" or "Table 2.": `tbl-2`. The mark after the number is
 * needed: "표 2에서 보듯" and "표 2 아래" are sentences.
 */
export function tableId(caption: string): string | null {
  const number = /^\s*(?:표|Table)\s*(\d+(?:[.-]\d+)*)[.:](?!\d)/iu.exec(caption)?.[1];
  return number ? `tbl-${number}` : null;
}

/** The number a caption starts with, as written: "그림 2.", "Fig. 3-1", "표 2:". Empty for an unnumbered caption. */
export function captionNumber(caption: string | undefined): string {
  return /^\s*(?:그림|표|Fig(?:ure)?\.?|Table)\s*\d+(?:[.-]\d+)*(?:[a-z]|\s*\([a-z]\))?(?![\p{L}\p{N}])[.:]?/iu.exec(caption ?? "")?.[0] ?? "";
}

/** `\tag{…}` and `\tag*{…}` in TeX source (no nested braces). */
export const TEX_TAG = /\\tag\*?\s*\{([^{}]*)\}/g;

/** True for a tag whose TeX is plain text, so its id is the same before and after KaTeX. */
export function plainTag(label: string): boolean {
  return /^[\p{L}\p{N}.\-–\s]+$/u.test(label);
}

/** A numbered equation, figure or table a post can link to. */
export interface NumberedTarget {
  id: string;
  /** Link text: "식 (3.14)", "그림 2", "표 2". */
  label: string;
  /** What it is, to tell several apart: the TeX or the caption. */
  hint: string;
}

const FIGURE_CAPTION = /<Figure\b(?:"[^"]*"|'[^']*'|[^>"'])*?\scaption=(?:\{\s*)?(?:"([^"]*)"|'([^']*)')/g;

const TABLE_DELIMITER = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
/** A line of a paragraph: not blank, a heading, a quote, a tag or a table row. */
const PARAGRAPH_LINE = /^ {0,3}(?!#{1,6}[ \t]|[>|<])\S/;

/** The paragraph right above each table, with or without a blank line between, and where it starts. */
function paragraphsAboveTables(prose: string): { text: string; index: number }[] {
  const lines = prose.split("\n");
  const found: { text: string; index: number }[] = [];
  lines.forEach((line, row) => {
    if (!TABLE_DELIMITER.test(line) || !lines[row - 1]?.includes("|")) return;
    let end = row - 1;
    while (end > 0 && !lines[end - 1]?.trim()) end--;
    let start = end;
    while (start > 0 && PARAGRAPH_LINE.test(lines[start - 1] ?? "")) start--;
    if (start === end) return;
    found.push({ text: lines.slice(start, end).join(" "), index: lines.slice(0, start).join("\n").length });
  });
  return found;
}

/** The body's numbered equations, figures and tables in reading order (code skipped), for the admin's link menu. */
export function numberedTargets(body: string): NumberedTarget[] {
  const { prose } = maskCode(body);
  const found: (NumberedTarget & { index: number })[] = [];
  for (const block of prose.matchAll(/\$\$([\s\S]*?)\$\$/g)) {
    const tex = block[1] ?? "";
    // "$$ … $$" within a line is inline math, which can't carry a number.
    if (!/^[ \t]*\r?\n/.test(tex)) continue;
    for (const tag of tex.matchAll(TEX_TAG)) {
      const number = (tag[1] ?? "").trim();
      const id = plainTag(number) ? equationId(number) : null;
      if (!id) continue;
      const label = tag[0].startsWith("\\tag*") ? `식 ${number}` : `식 (${number})`;
      found.push({ id, label, hint: tex.replace(TEX_TAG, "").replace(/\s+/g, " ").trim(), index: block.index + tag.index });
    }
  }
  for (const figure of prose.matchAll(FIGURE_CAPTION)) {
    const caption = figure[1] ?? figure[2] ?? "";
    const id = figureId(caption);
    if (!id) continue;
    const label = (FIGURE_NUMBER.exec(caption)?.[0] ?? "").trim();
    found.push({ id, label, hint: caption.slice(label.length).replace(/^[\s.:]+/, "").trim(), index: figure.index });
  }
  for (const { text, index } of paragraphsAboveTables(prose)) {
    const caption = text.replaceAll("**", "");
    const id = tableId(caption);
    if (!id) continue;
    const number = captionNumber(caption);
    found.push({ id, label: number.replace(/[.:]$/, "").trim(), hint: caption.slice(number.length).trim(), index });
  }
  const seen = new Set<string>();
  return found
    .sort((a, b) => a.index - b.index)
    .filter(({ id }) => !seen.has(id) && seen.add(id))
    .map(({ id, label, hint }) => ({ id, label, hint }));
}
