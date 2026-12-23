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
        return;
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
        return;
      }

      if (node.tagName === "table" && parent && typeof index === "number") {
        if (parent.type === "element" && hasClass(parent, "table-scroll")) return;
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
        return;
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
        return;
      }

      if (node.tagName === "img") {
        node.properties["loading"] ??= "lazy";
        node.properties["decoding"] ??= "async";
        return;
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
    });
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
  if (node.tagName === "sup" && node.children.some((c) => c.type === "element" && c.properties["dataFootnoteRef"] !== undefined)) return "";
  return node.children.map(renderedText).join("");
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
