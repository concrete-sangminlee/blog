import type { Element, ElementContent, Root } from "hast";
import { toString } from "hast-util-to-string";
import { SKIP, visit } from "unist-util-visit";
import { equationId } from "../anchors.ts";

const HEADING_RE = /^h[2-4]$/;
export const FOOTNOTE_LABEL_ID = "footnote-label";

interface CollectedHeading {
  slug: string;
  text: string;
}

interface ProseFile {
  path?: string;
  data: { astro?: { headings?: CollectedHeading[]; frontmatter?: Record<string, unknown> } };
}

/**
 * Astro's heading collector escapes "{" as "${" in .md files (so the text
 * can be embedded in its template output); undo that for display.
 */
export function headingDisplayText(text: string, filePath: string | undefined): string {
  return filePath?.endsWith(".mdx") ? text : text.replaceAll("${", "{");
}

/**
 * Post-processing for rendered Markdown/MDX prose:
 *
 * - Appends a focusable `#` permalink to every h2–h4 that has an id, so a
 *   reader can copy a link to a section. Labelled for screen readers;
 *   runs after Astro's heading-id pass so TOC text stays clean.
 * - Wraps tables in a horizontally scrollable, keyboard-focusable region
 *   so wide tables don't blow out the page width on phones.
 * - Lazy-loads and async-decodes prose images.
 * - Marks external links `rel="noopener noreferrer"` without forcing a
 *   new tab (readers decide that themselves).
 * - Gives a display equation numbered with \tag{…} an id (`eq-3.14`) so
 *   the text can link to it; the first equation with a number wins.
 * - Splits a display equation into the formula and its number, so a narrow
 *   screen can wrap or scroll the one and keep the other in sight.
 * - Keeps a particle on the line of the formula, "%" or closing bracket it
 *   follows ("$\xi$에서", "계수(rank)가").
 * - Keeps links to files on this site (a PDF, a dataset) out of Astro's
 *   viewport prefetch and the client router, which would download them
 *   as soon as the link scrolled into view, and again on click.
 */
export default function rehypeProse() {
  return (tree: Root, file: ProseFile) => {
    let tables = 0;
    const equations = new Set<string>();
    // Text collected by rehypeHeadingIds before KaTeX ran: toString() on the
    // heading now would read KaTeX's MathML, TeX annotation and HTML copies.
    const collected = new Map(
      (file.data.astro?.headings ?? []).map((h) => [h.slug, headingDisplayText(h.text, file.path)]),
    );
    // Labels for headings whose collected text reads badly: TeX source
    // ("강성 행렬 \mathbf{K}의 조립") or a footnote number ("제목1"). Read
    // from the rendered heading instead; PostLayout uses them in the TOC.
    const labels: Record<string, string> = {};
    visit(tree, "element", (node, index, parent) => {
      if (HEADING_RE.test(node.tagName) && typeof node.properties["id"] === "string") {
        const id = node.properties["id"];
        // GFM's visually hidden "각주" heading is not a real section, and a
        // heading with nothing sluggable (e.g. only an emoji) has id="".
        if (id && id !== FOOTNOTE_LABEL_ID) {
          const rendered = needsRenderedLabel(node) ? renderedText(node).replace(/\s+/g, " ").trim() : "";
          if (rendered) labels[id] = rendered;
          appendAnchor(node, id, rendered || collected.get(id));
        }
        return undefined;
      }

      if (node.tagName === "span" && hasClass(node, "katex-display")) {
        // One number: the whole formula is the target. Several (rows of an
        // align block, each with its own tag): each number is its own.
        const tags = equationTags(node);
        for (const tag of tags) {
          const id = equationId(renderedText(tag));
          if (!id || equations.has(id)) continue;
          equations.add(id);
          (tags.length === 1 ? node : tag).properties["id"] = id;
        }
        separateNumber(node);
        return SKIP;
      }

      if (hasClass(node, "katex")) {
        return parent && typeof index === "number" ? keepParticle(node, index, parent as Element | Root) : SKIP;
      }

      if (node.tagName === "table" && parent && typeof index === "number") {
        if (parent.type === "element" && hasClass(parent, "table-scroll")) return undefined;
        const wrapper: Element = {
          type: "element",
          tagName: "div",
          properties: {
            className: ["table-scroll"],
            tabIndex: 0,
            role: "region",
            // Numbered so several tables don't share one region name.
            ariaLabel: `표 ${++tables} (가로로 스크롤 가능)`,
          },
          children: [node],
        };
        parent.children[index] = wrapper;
        return undefined;
      }

      // GFM task items render a bare disabled checkbox; name it with the
      // item's text so screen readers say what is (not) done.
      if (
        node.tagName === "input" &&
        node.properties["type"] === "checkbox" &&
        parent?.type === "element" &&
        hasClass(parent, "task-list-item")
      ) {
        node.properties["ariaLabel"] ??= toString(parent).trim();
        return undefined;
      }

      if (node.tagName === "img") {
        node.properties["loading"] ??= "lazy";
        node.properties["decoding"] ??= "async";
        return undefined;
      }

      if (node.tagName === "a") {
        const href = node.properties["href"];
        if (typeof href === "string" && /^https?:\/\//.test(href)) {
          node.properties["rel"] = ["noopener", "noreferrer"];
        } else if (typeof href === "string" && isLocalFile(href)) {
          node.properties["dataAstroPrefetch"] = "false";
          node.properties["dataAstroReload"] = "";
        }
      }
      return undefined;
    });
    keepParticles(tree);
    if (Object.keys(labels).length > 0 && file.data.astro) {
      file.data.astro.frontmatter ??= {};
      file.data.astro.frontmatter["headingLabels"] = labels;
    }
  };
}

function needsRenderedLabel(heading: Element): boolean {
  let found = false;
  visit(heading, "element", (node) => {
    if (hasClass(node, "katex") || node.properties["dataFootnoteRef"] !== undefined) found = true;
  });
  return found;
}

/** Visible text of rendered markup, without KaTeX's MathML copy or footnote marks. */
function renderedText(node: ElementContent | Element): string {
  if (node.type === "text") return node.value;
  if (node.type !== "element") return "";
  if (hasClass(node, "katex-mathml") || hasClass(node, "heading-anchor")) return "";
  if (isFootnoteRef(node)) return "";
  return node.children.map(renderedText).join("");
}

function isFootnoteRef(node: Element): boolean {
  return node.tagName === "sup" && node.children.some((c) => c.type === "element" && c.properties["dataFootnoteRef"] !== undefined);
}

/** A same-site link whose path ends in a file extension other than .html. */
export function isLocalFile(href: string): boolean {
  if (/^[a-z][a-z\d+.-]*:|^\/\//i.test(href) || href.startsWith("#")) return false;
  const pathname = href.split(/[?#]/)[0] ?? "";
  const ext = /\.([a-z0-9]{1,8})$/i.exec(pathname)?.[1]?.toLowerCase();
  return ext !== undefined && ext !== "html" && ext !== "htm";
}

/** The rendered `\tag{…}` numbers of a display formula, one per tag. */
function equationTags(display: Element): Element[] {
  const tags: Element[] = [];
  visit(display, "element", (column) => {
    if (!hasClass(column, "katex-tag")) return undefined;
    visit(column, "element", (node) => {
      if (!hasClass(node, "mord") || !hasClass(node, "text")) return undefined;
      tags.push(node);
      return SKIP;
    });
    return SKIP;
  });
  return tags;
}

/**
 * Puts everything but the number of a display formula in .eq-body, next to
 * the untouched .katex-tag (laid out in typography.css).
 */
function separateNumber(display: Element) {
  visit(display, "element", (html) => {
    if (!hasClass(html, "katex-html")) return undefined;
    const isTag = (child: ElementContent) => child.type === "element" && hasClass(child, "katex-tag");
    const tags = html.children.filter(isTag);
    const statements = splitStatements(html.children.filter((child) => !isTag(child))).map(groupBrackets);
    const body = statements.length > 1 ? statements.map((boxes) => span("eq-part", boxes)) : (statements[0] ?? []);
    // KaTeX hides this drawn copy from screen readers, which read the MathML.
    // Hide its parts instead: .eq-body itself takes the focus to scroll.
    delete html.properties["ariaHidden"];
    for (const part of [...body, ...tags]) if (part.type === "element") part.properties["ariaHidden"] = "true";
    html.children = [span("eq-body", body), ...tags];
    return SKIP;
  });
}

/** Change in bracket depth over a part of a formula, starting from `depth`. */
function bracketDepth(part: ElementContent, depth: number): number {
  visit(part as Element, "element", (node) => {
    // \left…\right never breaks, and "\right." closes nothing.
    if (hasClass(node, "minner")) return SKIP;
    // KaTeX draws "))" as one element; a large bracket is one of several parts.
    const count = node.children.every((child) => child.type === "text") ? toString(node).length : 1;
    if (hasClass(node, "mopen")) depth += count;
    if (hasClass(node, "mclose")) depth = Math.max(0, depth - count);
    return undefined;
  });
  return depth;
}

/**
 * The statements of "M = …, \qquad V = …", without the space between them:
 * a narrow screen starts each on a line of its own (.eq-part) instead of
 * breaking after its "V =". KaTeX puts the space inside a box, which is cut
 * in two there.
 */
function splitStatements(boxes: ElementContent[]): ElementContent[][] {
  const statements: ElementContent[][] = [[]];
  let depth = 0;
  for (const box of boxes) {
    if (box.type !== "element" || !hasClass(box, "katex-base")) {
      statements.at(-1)?.push(box);
      continue;
    }
    const [strut, ...parts] = box.children;
    let children: ElementContent[] = [];
    const close = () => {
      if (strut && children.length > 0) statements.at(-1)?.push({ ...box, children: [strut, ...children] });
      children = [];
    };
    for (const part of parts) {
      depth = bracketDepth(part, depth);
      const space = part.type === "element" && hasClass(part, "mspace") ? String(part.properties["style"] ?? "") : "";
      if (depth === 0 && /margin-right:\s*2em/.test(space)) {
        close();
        statements.push([]);
        continue;
      }
      // The thin space KaTeX puts after a comma comes after the \qquad.
      if (space && children.length === 0 && statements.length > 1 && statements.at(-1)?.length === 0) continue;
      children.push(part);
    }
    close();
  }
  return statements.filter((statement) => statement.length > 0);
}

/**
 * Lets a display formula wrap only outside brackets: a line that ends in
 * "(δw′ −" is hard to read. KaTeX starts a new box after every relation and
 * binary operator; the boxes up to the closing bracket are kept together.
 */
function groupBrackets(boxes: ElementContent[]): ElementContent[] {
  const out: ElementContent[] = [];
  let group: ElementContent[] = [];
  let depth = 0;
  for (const box of boxes) {
    group.push(box);
    depth = bracketDepth(box, depth);
    if (depth > 0) continue;
    out.push(group.length > 1 ? span("glue", group) : box);
    group = [];
  }
  // A bracket that is never closed holds nothing together.
  return [...out, ...group];
}

/** Drawn length up to which an inline formula ("γ(ξ) = 0") stays on one line with its particle. */
const SHORT_FORMULA = 12;

/**
 * Keeps the particle or footnote number after an inline formula ("ξ에서")
 * and a bracket before it on the formula's line. Browsers may break beside
 * a formula's boxes whatever touches them, so the whole word is nowrap
 * (.glue), and only the boxes before the last one of a long formula may
 * still wrap (.loose).
 */
function keepParticle(formula: Element, index: number, parent: Element | Root): typeof SKIP | [typeof SKIP, number] {
  const before = parent.children[index - 1];
  const after = parent.children[index + 1];
  const open = before?.type === "text" ? (/[([{“‘"']+$/.exec(before.value)?.[0] ?? "") : "";
  const tail = after?.type === "text" ? (/^[^\s([{“‘]+/.exec(after.value)?.[0] ?? "") : "";
  const note = after?.type === "element" && isFootnoteRef(after) ? after : null;
  if (!open && !tail && !note) return SKIP;
  if (before?.type === "text") before.value = before.value.slice(0, before.value.length - open.length);
  if (after?.type === "text") after.value = after.value.slice(tail.length);
  visit(formula, "element", (html) => {
    if (!hasClass(html, "katex-html")) return undefined;
    if (html.children.length > 1 && renderedText(html).length > SHORT_FORMULA) {
      html.children = [span("loose", html.children.slice(0, -1)), ...html.children.slice(-1)];
    }
    return SKIP;
  });
  const text = (value: string): ElementContent[] => (value ? [{ type: "text", value }] : []);
  parent.children.splice(index, note ? 2 : 1, span("glue", [...text(open), formula, ...text(tail), ...(note ? [note] : [])]));
  return [SKIP, index + 1];
}

/** A closing mark and the Hangul after it: browsers break between them even with word-break: keep-all. */
const PARTICLE = /[)\]}%‰°′″℃”’」』】》〉][가-힣]+/gu;

/** `text` cut into pieces; the ones marked `glue` must stay on one line. */
export function particleParts(text: string): { text: string; glue: boolean }[] {
  const parts: { text: string; glue: boolean }[] = [];
  let at = 0;
  for (const { 0: word, index } of text.matchAll(PARTICLE)) {
    if (index > at) parts.push({ text: text.slice(at, index), glue: false });
    parts.push({ text: word, glue: true });
    at = index + word.length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), glue: false });
  return parts;
}

/** The same for "계수(rank)가" and "2.9%로" in plain text; code is left alone. */
function keepParticles(tree: Root) {
  visit(tree, (node, index, parent) => {
    if (node.type === "element" && (/^(?:pre|code|script|style|svg|math)$/.test(node.tagName) || hasClass(node, "katex") || hasClass(node, "glue"))) return SKIP;
    if (node.type !== "text" || !parent || typeof index !== "number") return undefined;
    const parts = particleParts(node.value);
    if (!parts.some((part) => part.glue)) return undefined;
    const nodes = parts.map(({ text, glue }): ElementContent => (glue ? span("glue", [{ type: "text", value: text }]) : { type: "text", value: text }));
    (parent as Element).children.splice(index, 1, ...nodes);
    return [SKIP, index + nodes.length];
  });
}

function span(className: string, children: ElementContent[]): Element {
  return { type: "element", tagName: "span", properties: { className: [className] }, children };
}

function hasClass(node: Element, name: string): boolean {
  const className = node.properties["className"];
  return Array.isArray(className) && className.includes(name);
}

function appendAnchor(heading: Element, id: string, collectedText?: string) {
  const text = (collectedText ?? toString(heading)).trim();
  // The permalink sits inside the heading, so its label would join the
  // heading's name ("결과 비교‘결과 비교’ 섹션 링크") in screen readers.
  if (text) heading.properties["ariaLabel"] ??= text;
  const anchor: ElementContent = {
    type: "element",
    tagName: "a",
    properties: {
      className: ["heading-anchor"],
      href: `#${id}`,
      ariaLabel: `‘${text}’ 섹션 링크`,
    },
    children: [
      {
        type: "element",
        tagName: "span",
        properties: { ariaHidden: "true" },
        children: [{ type: "text", value: "#" }],
      },
    ],
  };
  heading.children.push(anchor);
}
