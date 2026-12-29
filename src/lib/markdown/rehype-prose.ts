import type { Element, ElementContent, Root } from "hast";
import { toString } from "hast-util-to-string";
import { CONTINUE, SKIP, visit } from "unist-util-visit";
import { captionNumber, equationId, tableId } from "../anchors.ts";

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
 * - Turns a paragraph "표 2. …" right above a table into its caption and
 *   gives the table an id (`tbl-2`) to link to.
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
    const numbered = new Set<string>();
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
          if (!id || numbered.has(id)) continue;
          numbered.add(id);
          (tags.length === 1 ? node : tag).properties["id"] = id;
        }
        separateNumber(node);
        return SKIP;
      }

      if (hasClass(node, "katex")) return SKIP;

      if (node.tagName === "table" && parent && typeof index === "number") {
        if (parent.type === "element" && hasClass(parent, "table-scroll")) return undefined;
        const caption = tableCaption(parent as Element | Root, index);
        const wrapper: Element = {
          type: "element",
          tagName: "div",
          properties: {
            className: columnCount(node) >= WIDE_TABLE ? ["table-scroll", "wide"] : ["table-scroll"],
            tabIndex: 0,
            role: "region",
            // Counted when unnumbered, so several tables don't share one name.
            ariaLabel: `${caption?.label ?? `${++tables}번째 표`} (가로로 스크롤 가능)`,
          },
          children: [node],
        };
        if (!caption) {
          parent.children[index] = wrapper;
          return undefined;
        }
        const figure: Element = {
          type: "element",
          tagName: "figure",
          properties: { ...(numbered.has(caption.id) ? {} : { id: caption.id }), className: ["table-figure"] },
          children: [{ type: "element", tagName: "figcaption", properties: {}, children: caption.children }, wrapper],
        };
        numbered.add(caption.id);
        parent.children.splice(caption.index, index - caption.index + 1, figure);
        // On to the table's own cells, then to what follows the figure.
        return [CONTINUE, caption.index + 1];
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

/** Columns from which a table's first column stays put on a phone while the rest scrolls. */
const WIDE_TABLE = 5;

function columnCount(table: Element): number {
  let count = 0;
  visit(table, "element", (node) => {
    if (node.tagName !== "tr") return undefined;
    count = Math.max(count, node.children.filter((child) => child.type === "element").length);
    return SKIP;
  });
  return count;
}

/** The paragraph "표 2. …" right above the table at `index`, if there is one. */
function tableCaption(parent: Element | Root, index: number) {
  let at = index - 1;
  while (at >= 0 && isBlank(parent.children[at])) at--;
  const above = parent.children[at];
  if (above?.type !== "element" || above.tagName !== "p") return null;
  const text = renderedText(above).trim();
  const id = tableId(text);
  if (!id) return null;
  const number = captionNumber(text);
  // Bold in the source or not, the number looks the same as a figure's.
  const bare = cutStart(above.children, number);
  const children = bare ? [span("caption-number", [{ type: "text", value: number }]), ...bare] : above.children;
  return { id, index: at, label: number.replace(/[.:]$/, ""), children };
}

function isBlank(node: Root["children"][number] | undefined): boolean {
  return node?.type === "text" && !node.value.trim();
}

/** `nodes` without the text they start with, or null when other markup splits that text. */
function cutStart(nodes: ElementContent[], start: string): ElementContent[] | null {
  const [first, ...rest] = nodes;
  if (first?.type === "text") {
    const value = first.value.trimStart();
    return value.startsWith(start) ? [{ type: "text", value: value.slice(start.length) }, ...rest] : null;
  }
  if (first?.type !== "element") return null;
  const children = cutStart(first.children, start);
  if (!children) return null;
  const empty = children.every((child) => child.type === "text" && !child.value);
  return empty ? rest : [{ ...first, children }, ...rest];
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

/** Keeps particles with what they follow, in text and after formulas; code is left alone. */
function keepParticles(tree: Root) {
  visit(tree, (node, index, parent) => {
    if (!parent || typeof index !== "number") return undefined;
    if (node.type === "element") {
      if (/^(?:pre|code|script|style|svg|math)$/.test(node.tagName) || hasClass(node, "katex-display")) return SKIP;
      if (!endsInFormula(node)) return undefined;
      keepFormula(node, index, parent as Element | Root);
      return [hasClass(node, "katex") ? SKIP : CONTINUE, index + 1];
    }
    if (node.type !== "text") return undefined;
    const parts = particleParts(node.value);
    if (!parts.some((part) => part.glue)) return undefined;
    const nodes = parts.map(({ text, glue }): ElementContent => (glue ? span("glue", [{ type: "text", value: text }]) : { type: "text", value: text }));
    (parent as Element).children.splice(index, 1, ...nodes);
    return [SKIP, index + nodes.length];
  });
}

/** Drawn length up to which an inline formula ("γ(ξ) = 0") stays on one line. */
const SHORT_FORMULA = 12;

/** Whether `node` is an inline formula, or bold text or a link that ends in one. */
function endsInFormula(node: Element): boolean {
  if (hasClass(node, "katex")) return true;
  const last = node.children.at(-1);
  return /^(?:strong|em|del|a)$/.test(node.tagName) && last?.type === "element" && endsInFormula(last);
}

/**
 * Keeps what touches a formula on its line: a bracket before it, and the
 * particle ("ξ에서") or footnote number after it. Browsers may break beside
 * a formula's boxes whatever touches them, so the whole word goes in one
 * .glue. A short one stays on one line (.whole); a long one may still wrap,
 * except before its last box (.loose).
 */
function keepFormula(node: Element, index: number, parent: Element | Root) {
  const word: ElementContent[] = [node];
  const before = parent.children[index - 1];
  const open = before?.type === "text" ? /[([{“‘"']+$/.exec(before.value)?.[0] : undefined;
  if (before?.type === "text" && open) {
    before.value = before.value.slice(0, -open.length);
    word.unshift({ type: "text", value: open });
  }
  for (let next = parent.children[index + 1]; next; next = parent.children[index + 1]) {
    if (next.type === "text") {
      const value = /^[^\s([{“‘]+/.exec(next.value)?.[0] ?? "";
      if (value) word.push({ type: "text", value });
      next.value = next.value.slice(value.length);
      if (next.value) break;
    } else if (next.type === "element" && isFootnoteRef(next)) word.push(next);
    else break;
    parent.children.splice(index + 1, 1);
  }
  const short = renderedText(node).length <= SHORT_FORMULA;
  // Bold text and links always: in .glue they need no word joiner (typography.css).
  if (word.length === 1 && hasClass(node, "katex") && !(short && (drawnPart(node)?.children.length ?? 0) > 1)) return;
  if (!short) loosen(node);
  parent.children[index] = span(short ? "glue whole" : "glue", word);
}

/** The part of a formula that is drawn; a line may break between its children. */
function drawnPart(formula: Element): Element | undefined {
  return formula.children.find((child): child is Element => child.type === "element" && hasClass(child, "katex-html"));
}

/** Lets a long formula, or the text that ends in one, wrap except before its last piece. */
function loosen(node: Element) {
  const formula = hasClass(node, "katex");
  if (formula && renderedText(node).length <= SHORT_FORMULA) return;
  const box = formula ? drawnPart(node) : node;
  const last = box?.children.at(-1);
  if (!box || !last) return;
  if (box.children.length > 1) box.children = [span("loose", box.children.slice(0, -1)), last];
  if (!formula && last.type === "element") loosen(last);
}

function span(className: string, children: ElementContent[]): Element {
  return { type: "element", tagName: "span", properties: { className: className.split(" ") }, children };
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
