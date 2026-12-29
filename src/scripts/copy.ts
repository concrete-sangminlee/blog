/**
 * A copy of part of the post, to show somewhere else on the page. Ids,
 * focus stops, footnote back links and the zoom button's role belong to
 * the original.
 */
export function copyOf(original: Element): HTMLElement {
  const copy = original.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("[data-footnote-backref]").forEach((link) => link.remove());
  for (const el of [copy, ...copy.querySelectorAll("*")]) {
    for (const name of ["id", "tabindex", "role", "aria-label"]) el.removeAttribute(name);
    if (!(el instanceof HTMLImageElement)) continue;
    el.classList.remove("zoomable");
    // The original may not have scrolled into view yet.
    el.loading = "eager";
  }
  return copy;
}
