/** The @font-face src/utils/heading-font.ts builds. */
export const HEADING_FONT = "Heading KR";

const HANGUL = /[\u3131-\u318E\uAC00-\uD7A3]/;
/** Greek (Newmark-β), Hangul with its lone letters (ㄱ형강), Hanja: Newsreader has none of them. */
const NOT_LATIN = /[\u0370-\u03FF\u3131-\u318E\u4E00-\u9FFF\uAC00-\uD7A3]/g;

/** The characters of a text that the heading font has to draw, each once. */
export function headingLetters(text: string): string[] {
  return [...new Set(text.match(NOT_LATIN) ?? [])].sort();
}

export function unicodeRange(chars: readonly string[]): string {
  return chars.map((c) => `U+${c.charCodeAt(0).toString(16).toUpperCase()}`).join(",");
}

/**
 * Headings with Hangul that the page's heading font can't draw, so that a
 * word would mix two typefaces. Greek is left out: KaTeX writes σ where the
 * heading's source says \sigma, and draws it with its own font.
 */
export function missingHangul(html: string, headings: readonly string[]): { heading: string; missing: string[] }[] {
  const range = new RegExp(`font-family:"${HEADING_FONT}"[^}]*unicode-range:([^;}]*)`).exec(html)?.[1] ?? "";
  const covered = new Set(range.split(",").map((point) => String.fromCharCode(parseInt(point.slice(2), 16))));
  return headings
    .map((heading) => ({ heading, missing: headingLetters(heading).filter((c) => HANGUL.test(c) && !covered.has(c)) }))
    .filter(({ missing }) => missing.length > 0);
}
