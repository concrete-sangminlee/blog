/**
 * Addresses for numbered equations and figures, so a post can link to
 * "식 (3.14)" with `[식 (3.14)](#eq-3.14)` and to "그림 2" with
 * `[그림 2](#fig-2)`. The build (rehype-prose, <Figure>) gives the ids and
 * the content check flags links to numbers the post doesn't have.
 */

/** Characters kept in an id; everything else is dropped. */
const UNSAFE = /[^\p{L}\p{N}._-]/gu;

function clean(label: string): string {
  return label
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

const FIGURE_NUMBER = /^\s*(?:그림|Fig(?:ure)?\.?)\s*(\d+(?:[.-]\d+)*[a-z]?)(?![\p{L}\p{N}])/iu;

/**
 * Id for a figure whose caption starts with its number ("그림 2. …",
 * "Fig. 3-1 …"): `fig-2`, `fig-3-1`. Null for an unnumbered caption.
 */
export function figureId(caption: string | undefined): string | null {
  const match = caption?.match(FIGURE_NUMBER);
  return match?.[1] ? `fig-${match[1].toLowerCase()}` : null;
}

/** `\tag{…}` and `\tag*{…}` in TeX source (no nested braces). */
export const TEX_TAG = /\\tag\*?\s*\{([^{}]*)\}/g;

/** True for a tag whose TeX is plain text, so its id is the same before and after KaTeX. */
export function plainTag(label: string): boolean {
  return /^[\p{L}\p{N}.\-\s]+$/u.test(label);
}
