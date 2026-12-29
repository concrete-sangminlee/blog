/**
 * Shows what a link in the text points to, a footnote or a numbered
 * formula, figure or table, without leaving the line: in a box beside the
 * link with a mouse or the keyboard, in a sheet at the bottom of the screen
 * on touch. The link itself still leads there.
 */
import { decoded } from "@/lib/decoded";
import { copyOf } from "./copy";
import { fitFormulas } from "./formulas";

const REFERENCE = 'a:is([data-footnote-ref], [href^="#eq-"], [href^="#fig-"], [href^="#tbl-"]):not(.heading-anchor)';
const isNote = (link: HTMLAnchorElement) => link.dataset["footnoteRef"] !== undefined;

const canHover = window.matchMedia("(hover: hover) and (pointer: fine)");

// Links in the text only: showing a note for one inside the box would
// replace the box's contents under the pointer.
const reference = (event: Event) =>
  (event.target as Element | null)?.closest?.<HTMLAnchorElement>(`.prose:not(#fn-preview, #ref-sheet) ${REFERENCE}`) ?? null;

/** The note, formula, figure or table a link points to. */
function targetOf(link: HTMLAnchorElement): HTMLElement | null {
  const id = (link.getAttribute("href") ?? "").slice(1);
  // As written first: a Korean label ([^출처]) is percent-encoded in the id too.
  const target = document.getElementById(id) ?? document.getElementById(decoded(id));
  // One number of several belongs to its whole formula.
  return target?.closest<HTMLElement>(".katex-display") ?? target;
}

/** The target's copy; a note without the list item around it. */
function contentOf(target: HTMLElement): Node[] {
  const copy = copyOf(target);
  return target.matches("li") ? Array.from(copy.childNodes) : [copy];
}

/* Mouse and keyboard: hovering or tabbing to the link shows the box. It
   stays open while the pointer is over it, so links inside it can be
   clicked. */

let showTimer = 0;
let hideTimer = 0;
/** The link whose target the box shows, or showed last. */
let shown: HTMLAnchorElement | null = null;

/** The box describes the link only while it shows the link's target. */
function describe(link: HTMLAnchorElement | null) {
  if (shown && isNote(shown)) shown.setAttribute("aria-describedby", "footnote-label");
  else shown?.removeAttribute("aria-describedby");
  shown = link;
  link?.setAttribute("aria-describedby", "fn-preview");
}

function previewBox(): HTMLElement {
  let box = document.getElementById("fn-preview");
  if (!box) {
    box = document.createElement("div");
    box.id = "fn-preview";
    box.setAttribute("role", "tooltip");
    box.hidden = true;
    box.addEventListener("mouseenter", () => window.clearTimeout(hideTimer));
    box.addEventListener("mouseleave", () => {
      // A drag that selects the note's text often runs past the box's
      // edge (typography.css keeps the selection inside). The box then
      // stays, with the selection, until the next press outside it.
      if (document.querySelector("#fn-preview:active")) document.addEventListener("mousedown", pressAfterDrag, { once: true });
      else hidePreview();
    });
    document.body.append(box);
  }
  return box;
}

function showPreview(link: HTMLAnchorElement) {
  if (!canHover.matches) return;
  const target = targetOf(link);
  if (!target) return;
  const { top, bottom } = target.getBoundingClientRect();
  const header = document.getElementById("site-header")?.getBoundingClientRect().bottom ?? 0;
  // What is on screen already needs no copy over the text.
  if (!isNote(link) && top >= Math.max(0, header) && bottom <= window.innerHeight) return;
  window.clearTimeout(hideTimer);
  const box = previewBox();
  if (!box.hidden && link === shown) return;
  box.className = isNote(link) ? "fn-preview prose" : "fn-preview ref-card prose";
  box.replaceChildren(...contentOf(target));
  box.hidden = false;
  fitFormulas(box);
  describe(link);
  place(box, link);
  // A figure further down may not have loaded: the box grows when it does.
  box.querySelectorAll("img").forEach((img) => img.addEventListener("load", () => place(box, link), { once: true }));
}

/** Below the link, kept inside the viewport; above it near the bottom. */
function place(box: HTMLElement, link: HTMLAnchorElement) {
  const r = link.getBoundingClientRect();
  const width = box.offsetWidth;
  const left = Math.min(Math.max(8, r.left + r.width / 2 - width / 2), document.documentElement.clientWidth - width - 8);
  const below = r.bottom + 8 + box.offsetHeight < window.innerHeight;
  box.style.left = `${left + window.scrollX}px`;
  box.style.top = `${(below ? r.bottom + 8 : r.top - 8 - box.offsetHeight) + window.scrollY}px`;
}

function hidePreview() {
  window.clearTimeout(showTimer);
  window.clearTimeout(hideTimer);
  hideTimer = window.setTimeout(() => {
    const box = document.getElementById("fn-preview");
    if (box) box.hidden = true;
    describe(null);
  }, 150);
}

function pressAfterDrag(event: MouseEvent) {
  if (!(event.target as Element | null)?.closest?.("#fn-preview")) hidePreview();
}

document.addEventListener("mouseover", (event) => {
  const link = reference(event);
  if (!link) return;
  if (isNote(link)) return showPreview(link);
  // A card is large: not for a pointer that only crosses the link.
  window.clearTimeout(showTimer);
  showTimer = window.setTimeout(() => showPreview(link), 150);
});
document.addEventListener("mouseout", (event) => {
  if (reference(event)) hidePreview();
});
document.addEventListener("focusin", (event) => {
  const link = reference(event);
  // Following a note's back link with the mouse focuses the number too.
  if (link?.matches(":focus-visible")) showPreview(link);
});
document.addEventListener("focusout", (event) => {
  // Pressing the mouse in the box takes focus from the link; keep the box
  // for the click or selection. Its mouseleave hides it later.
  if (reference(event) && !document.querySelector("#fn-preview:active")) hidePreview();
});
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") document.getElementById("fn-preview")?.setAttribute("hidden", "");
});
// A click follows the link as before; the box would only cover the target.
document.addEventListener("click", (event) => {
  if (!(event.target as Element | null)?.closest(`.prose ${REFERENCE}`)) return;
  window.clearTimeout(showTimer);
  document.getElementById("fn-preview")?.setAttribute("hidden", "");
});

/* Touch: a tap opens the sheet and leaves the reader where they were. It
   stays while they scroll; a tap outside, Escape or either control in its
   bar closes it. */

/** The link whose target the sheet shows. */
let opener: HTMLAnchorElement | null = null;

function sheetBox(): HTMLElement {
  let sheet = document.getElementById("ref-sheet");
  if (!sheet) {
    sheet = document.createElement("div");
    sheet.id = "ref-sheet";
    sheet.className = "ref-sheet prose";
    sheet.popover = "auto";
    sheet.tabIndex = -1;
    sheet.setAttribute("role", "dialog");
    sheet.addEventListener("click", (event) => {
      if (!(event.target as Element).closest('a[href^="#"]')) return;
      // The reader goes on from where the link leads.
      opener = null;
      document.getElementById("ref-sheet")?.hidePopover();
    });
    sheet.addEventListener("toggle", () => {
      // Escape gives the focus back by itself; a tap outside leaves it nowhere.
      if (document.activeElement === document.body) opener?.focus({ preventScroll: true });
    });
    document.body.append(sheet);
  }
  return sheet;
}

function openSheet(link: HTMLAnchorElement, target: HTMLElement) {
  const name = isNote(link) ? `각주 ${link.textContent}` : (link.textContent ?? "").trim();
  const bar = document.createElement("div");
  bar.className = "ref-sheet-bar";
  const title = document.createElement("strong");
  title.textContent = name;
  const go = document.createElement("a");
  go.href = link.getAttribute("href") ?? "";
  go.textContent = isNote(link) ? "각주 목록에서 보기" : "본문에서 보기";
  const sheet = sheetBox();
  // A screen reader has no "outside" to tap, and iOS before 18.3 ignores that tap.
  const close = document.createElement("button");
  close.type = "button";
  close.setAttribute("aria-label", "닫기");
  close.textContent = "×";
  close.addEventListener("click", () => sheet.hidePopover());
  bar.append(title, go, close);

  sheet.setAttribute("aria-label", name);
  sheet.replaceChildren(bar, ...contentOf(target));
  if (!sheet.matches(":popover-open")) sheet.showPopover();
  sheet.scrollTop = 0;
  fitFormulas(sheet);
  // What still scrolls sideways has to be reachable from the keyboard.
  for (const el of sheet.querySelectorAll<HTMLElement>(".eq-body, .table-scroll")) {
    if (el.scrollWidth <= el.clientWidth + 1) continue;
    el.tabIndex = 0;
    el.setAttribute("role", "region");
    el.setAttribute("aria-label", `${name} (가로로 스크롤 가능)`);
  }
  opener = link;
  sheet.focus({ preventScroll: true });
}

// Capture: before the client router follows the link.
document.addEventListener(
  "click",
  (event) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const link = reference(event);
    if (!link || canHover.matches || !("showPopover" in link)) return;
    const target = targetOf(link);
    if (!target) return;
    event.preventDefault();
    openSheet(link, target);
  },
  true,
);

document.addEventListener("astro:before-swap", () => {
  document.getElementById("fn-preview")?.remove();
  document.getElementById("ref-sheet")?.remove();
});
