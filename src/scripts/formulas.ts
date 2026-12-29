/**
 * Fits display formulas to the column. One that is up to a quarter too wide
 * shrinks to stay on one line; a wider one wraps at its relations
 * (typography.css, which does so without JavaScript), at full size unless a
 * little less keeps a line whole that would otherwise break or scroll.
 */

import { decoded } from "@/lib/decoded";

/** Below this share of its size a formula would be hard to read. */
const SMALLEST = 0.8;

/** Sets --fit on every formula in `root`, and returns the formulas. */
export function fitFormulas(root: ParentNode): HTMLElement[] {
  const formulas = [...root.querySelectorAll<HTMLElement>(".eq-body")];
  // Read everything first: writing in between would lay the page out again
  // for every formula.
  const fits = formulas.map((formula) => {
    const row = formula.parentElement as HTMLElement;
    const number = row.querySelector(":scope > .katex-tag > :last-child");
    const numberWidth = number ? number.getBoundingClientRect().width + parseFloat(getComputedStyle(number).marginLeft) : 0;
    // The numbers of several rows shrink with the rows, a single one doesn't.
    const shrinks = number?.matches(".vlist-t") ? numberWidth : 0;
    const now = Number(row.style.getPropertyValue("--fit") || 1);
    // 3px: the padding at the formula's end, and rounding.
    const room = row.clientWidth - (numberWidth - shrinks) - 3;
    for (const width of widths(formula)) {
      const fit = (room / (width + shrinks)) * now;
      if (fit >= 1) return "";
      if (fit >= SMALLEST) return String(Math.floor(fit * 100) / 100);
    }
    return "";
  });
  formulas.forEach((formula, i) => formula.parentElement?.style.setProperty("--fit", fits[i] ?? ""));
  return formulas;
}

/**
 * The width a formula needs on one line, with one line per statement, and
 * for its widest piece alone; the same whether or not it wraps now.
 */
function widths(formula: HTMLElement): number[] {
  const parts = formula.querySelectorAll(":scope > .eq-part");
  const gap = parseFloat(getComputedStyle(formula).columnGap) || 0;
  let piece = 0;
  const lines = [...(parts.length > 0 ? parts : [formula])].map((part) => {
    let line = 0;
    let widest = 0;
    for (const box of part.children) {
      const { width } = box.getBoundingClientRect();
      line = box.matches(".katex-newline") ? 0 : line + width;
      widest = Math.max(widest, line);
      if (!box.matches(".katex-newline")) piece = Math.max(piece, width);
    }
    return widest;
  });
  return [lines.reduce((sum, line) => sum + line, gap * (lines.length - 1)), Math.max(...lines), piece];
}

/**
 * Fits the post's formulas. What still scrolls (one wide matrix) becomes a
 * named, focusable region like the table wrappers, because keyboard users
 * can only scroll what they can focus; the rest stays out of the tab order.
 */
export function markScrollableMath() {
  const formulas = fitFormulas(document.querySelector("article .prose") ?? document);
  const scrolls = formulas.map((formula) => formula.scrollWidth > formula.clientWidth + 1);
  formulas.forEach((formula, i) => {
    if (scrolls[i]) {
      formula.tabIndex = 0;
      formula.setAttribute("role", "region");
      formula.setAttribute("aria-label", `수식 ${i + 1} (가로로 스크롤 가능)`);
    } else {
      for (const name of ["tabindex", "role", "aria-label"]) formula.removeAttribute(name);
    }
  });
  aimAgain();
}

/**
 * True while the page still shows what its address points at: opened at
 * #eq-13 and not scrolled since. A reload or the Back button puts back an
 * old position instead, which must stay.
 */
let aiming = (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "navigate";

/** Fonts and fitting changed the height of what is above the target. */
function aimAgain() {
  if (!aiming || location.hash.length < 2) return;
  const id = location.hash.slice(1);
  const target = document.getElementById(id) ?? document.getElementById(decoded(id));
  target?.scrollIntoView({ behavior: "instant" });
}

for (const type of ["wheel", "touchmove", "keydown", "pointerdown"]) {
  window.addEventListener(type, () => (aiming = false), { passive: true });
}
document.addEventListener("astro:before-swap", (event) => (aiming = event.navigationType !== "traverse"));

document.addEventListener("astro:page-load", markScrollableMath);
// The boxes are only as wide as they will be once KaTeX's fonts are in.
document.fonts.addEventListener("loadingdone", markScrollableMath);
let resizeTimer = 0;
window.addEventListener(
  "resize",
  () => {
    window.clearTimeout(resizeTimer);
    resizeTimer = window.setTimeout(markScrollableMath, 200);
  },
  { passive: true },
);
