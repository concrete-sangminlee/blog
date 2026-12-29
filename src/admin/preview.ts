/**
 * The admin preview: how a body is turned into roughly what the site
 * renders. Framework-free so it is unit-tested in Node.
 */

import type { TokenizerAndRendererExtension, TokenizerObject } from "marked";
import { equationId, figureId, plainTag, tableId, TEX_TAG } from "../lib/anchors.ts";

/** A display formula with the ids the build gives its `\tag{…}` numbers, so links to them work. */
export function displayMath(tex: string, html: string): string {
  const ids = [...tex.matchAll(TEX_TAG)]
    .map(([, label = ""]) => (plainTag(label) ? equationId(label) : null))
    .filter((id) => id !== null);
  const [first, ...rest] = ids;
  return `<div class="math-display"${first ? ` id="${first}"` : ""}>${rest.map((id) => `<span id="${id}"></span>`).join("")}${html}</div>`;
}

/**
 * `$…$` and `$$…$$` for marked, read the way the build (remark-math) reads
 * them: a display formula has its `$$` on lines of their own, text after
 * the opening `$$` is dropped, and without a closing line it runs to the
 * end. `$$…$$` within a line is inline, and so is "$5와 $" in "$5와 $6":
 * better seen here than after publishing.
 */
export function mathExtensions(render: (tex: string, displayMode: boolean) => string): TokenizerAndRendererExtension[] {
  return [
    {
      name: "mathBlock",
      level: "block",
      start: (src) => {
        const at = src.search(/\n {0,3}\$\$[^$\n]*\n/);
        return at < 0 ? undefined : at;
      },
      tokenizer(src) {
        const match = /^ {0,3}(\${2,})[^$\n]*(?:\n([\s\S]*?))??(?:\n {0,3}\1\$*[ \t]*(?:\n|$)|$)/.exec(src);
        return match ? { type: "mathBlock", raw: match[0], text: match[2] ?? "" } : undefined;
      },
      renderer: (token) => displayMath(String(token["text"]), render(String(token["text"]), true)),
    },
    {
      name: "mathInline",
      level: "inline",
      start: (src) => {
        const at = src.indexOf("$");
        return at < 0 ? undefined : at;
      },
      tokenizer(src) {
        const match = /^(\$+)(?!\$)([\s\S]*?[^$])\1(?!\$)/.exec(src);
        return match ? { type: "mathInline", raw: match[0], text: (match[2] ?? "").trim() } : undefined;
      },
      renderer: (token) => render(String(token["text"]), false),
    },
  ];
}

/** Only "~~" strikes through, as in the build; a single "~" is a range (24~30 MPa). */
export const strikethrough: TokenizerObject = { del: (src) => (src.startsWith("~~") ? false : undefined) };

/**
 * Point in-page links at the preview itself. A srcdoc frame resolves "#x"
 * against the admin's address, so a click on a footnote or an equation
 * link loaded the admin page into the preview.
 */
export function framePageLinks(html: string): string {
  return html.replaceAll('href="#', 'href="about:srcdoc#');
}

/** The build's numbered tables: a paragraph "표 2. …" right above a table becomes its caption, with an id to link to. */
export function numberedTables(html: string): string {
  return html.replace(/<p>((?:(?!<\/?p>)[\s\S])*)<\/p>\s*(<table>[\s\S]*?<\/table>)/g, (match, caption: string, table: string) => {
    const id = tableId(caption.replace(/<[^>]*>/g, ""));
    return id ? `<figure id="${id}" class="table"><figcaption>${caption}</figcaption>${table}</figure>` : match;
  });
}

/* Preview: rendered in a sandboxed iframe (no scripts, opaque origin). */
export const PREVIEW_STYLE = `
  body{margin:0;padding:2rem 1.5rem;background:#08080a;color:#e4e0d9;font:17px/1.85 "Pretendard Variable",system-ui,sans-serif;word-break:keep-all}
  main{max-width:720px;margin:0 auto}
  h1,h2,h3,h4{font-family:Georgia,serif;line-height:1.3;margin:2.2rem 0 1rem}
  h2{border-bottom:1px solid #1a1a1e;padding-bottom:.5rem}
  a{color:#e8a849}strong{color:#e8a849}
  code{font-family:ui-monospace,monospace;font-size:.85em;background:#111114;border:1px solid #1a1a1e;border-radius:.3rem;padding:.15em .4em}
  pre{background:#111114;border:1px solid #1a1a1e;border-radius:.5rem;padding:1rem;overflow:auto}pre code{border:0;padding:0}
  blockquote{margin:2rem 0;padding:.8rem 1.4rem;border-left:2px solid #e8a849;background:rgba(232,168,73,.07);color:#9b968f}
  table{border-collapse:collapse;width:100%}th,td{border-bottom:1px solid #1a1a1e;padding:.6rem .8rem}th:not([align]),td:not([align]){text-align:left}
  img{max-width:100%;height:auto;border-radius:.6rem;background:#f4f2ee}iframe,video{display:block;max-width:100%;border:0}hr{border:0;height:1px;background:#1a1a1e;margin:3rem 0}
  .lede{color:#9b968f}figure{margin:2rem 0}figcaption{text-align:center;font-size:.85rem;color:#85807a}.table figcaption{margin-bottom:.5rem;text-align:left}
  .math-display{overflow-x:auto;margin:1.5rem 0}.math-display:target,figure:target{background:rgba(232,168,73,.15);border-radius:.375rem}
  .callout{margin:2rem 0;padding:1rem 1.25rem;border-left:3px solid #e8a849;border-radius:.5rem;background:rgba(232,168,73,.06)}
  .callout strong{display:block;font-size:.8rem}.callout-note{border-color:#7aa2f7}.callout-tip{border-color:#73c991}.callout-danger{border-color:#f7768e}
  .fn-ref a{font-size:.75em;text-decoration:none}.footnotes{margin-top:3rem;padding-top:1rem;border-top:1px solid #1a1a1e;font-size:.9rem;color:#9b968f}.footnotes h2{font-size:.75rem;border:0;margin-top:0}`;

/** What is rewritten outside code blocks. A code span comes first, so whatever it holds is left alone; it can't cross a blank line. */
const INLINE_CODE = /(?<![\\`])(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\1(?!`)/;
const ATTRS = /(?:"[^"]*"|'[^']*'|[^>"'])*?/;
const REWRITES = new RegExp(
  `${INLINE_CODE.source}|<Callout\\b(?<callout>${ATTRS.source})>|(?<end></Callout>)|<Figure\\b(?<figure>${ATTRS.source})/>|\\[\\^(?<note>[^\\]\\s]+)\\](?!:)`,
  "g",
);

/**
 * Approximate the build for the preview: MDX imports dropped, <Callout> and
 * <Figure> rewritten, footnotes collected. Code is left exactly as written
 * (an "import numpy" line inside a fence is code, not MDX). With `mdx:
 * false` (a .md post) imports and components stay as written: the site
 * doesn't know them there either, and shows no figure.
 */
export function previewSource(markdown: string, { mdx = true } = {}): { markdown: string; footnotes: { label: string; text: string }[] } {
  const attr = (attrs: string, name: string) => {
    const match = attrs.match(new RegExp(`\\b${name}=(?:\\{\\s*)?(?:"([^"]*)"|'([^']*)')`));
    return match?.[1] ?? match?.[2] ?? "";
  };
  const escapeAttr = (value: string) => value.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);
  const definitions = new Map<string, string>();
  const order: string[] = [];

  // Runs of lines inside and outside code blocks. Definitions are collected
  // first: a reference without one stays literal, as on the site.
  const runs: { code: boolean; lines: string[] }[] = [];
  const add = (code: boolean, line: string) => {
    const last = runs.at(-1);
    if (last?.code === code) last.lines.push(line);
    else runs.push({ code, lines: [line] });
  };
  let fence: string | null = null;
  let quoted = false;
  for (const line of markdown.split("\n")) {
    const marker = /^(?:[ \t]*(?:>|(?:[-*+]|\d+[.)])[ \t]))*[ \t]*(`{3,}(?!.*`)|~{3,})/.exec(line)?.[1];
    if (fence && quoted && !/^\s*>/.test(line)) fence = null; // the quote ended
    if (fence) {
      const text = (quoted ? line.replace(/^[\s>]+/, "") : line).trim();
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && text === marker) fence = null;
      add(true, line);
      continue;
    }
    if (marker) {
      fence = marker;
      quoted = /^\s*>/.test(line);
      add(true, line);
      continue;
    }
    if (mdx && /^(?:import|export)\s/.test(line)) continue;
    const definition = /^ {0,3}\[\^([^\]\s]+)\]:\s*(.*)$/.exec(line);
    if (definition?.[1]) {
      definitions.set(definition[1].toLowerCase(), definition[2] ?? "");
      continue;
    }
    add(false, line);
  }

  // Whole runs, not lines: a component may be written over several lines.
  const rewrite = (prose: string) =>
    prose.replace(REWRITES, (match: string, ...args: unknown[]) => {
      const { callout, end, figure, note } = args.at(-1) as Record<string, string | undefined>;
      if (!mdx && note === undefined) return match;
      if (callout !== undefined) {
        const type = attr(callout, "type") || "note";
        const title = attr(callout, "title") || { note: "참고", tip: "팁", warning: "주의", danger: "경고" }[type] || "참고";
        return `<div class="callout callout-${escapeAttr(type)}"><strong>${escapeAttr(title)}</strong>\n\n`;
      }
      if (end) return "\n\n</div>";
      if (figure !== undefined) {
        const caption = attr(figure, "caption");
        const id = figureId(caption);
        return `<figure${id ? ` id="${id}"` : ""}><img src="${escapeAttr(attr(figure, "src"))}" alt="${escapeAttr(attr(figure, "alt"))}"><figcaption>${escapeAttr(caption)}</figcaption></figure>`;
      }
      const label = note?.toLowerCase();
      if (label === undefined || !definitions.has(label)) return match;
      // Footnote references become numbered superscripts, as on the site.
      if (!order.includes(label)) order.push(label);
      const n = order.indexOf(label) + 1;
      return `<sup class="fn-ref"><a href="#fn-${n}">${n}</a></sup>`;
    });
  const out = runs.map(({ code, lines }) => (code ? lines.join("\n") : rewrite(lines.join("\n"))));
  return { markdown: out.join("\n"), footnotes: order.map((label) => ({ label, text: definitions.get(label) ?? "" })) };
}
