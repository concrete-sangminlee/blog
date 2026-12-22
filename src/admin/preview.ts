/**
 * The admin preview: how a body is turned into roughly what the site
 * renders. Framework-free so it is unit-tested in Node.
 */

import { equationId, figureId, plainTag, TEX_TAG } from "../lib/anchors.ts";

/** A display formula with the ids the build gives its `\tag{…}` numbers, so links to them work. */
export function displayMath(tex: string, html: string): string {
  const ids = [...tex.matchAll(TEX_TAG)]
    .map(([, label = ""]) => (plainTag(label) ? equationId(label) : null))
    .filter((id) => id !== null);
  const [first, ...rest] = ids;
  return `<div class="math-display"${first ? ` id="${first}"` : ""}>${rest.map((id) => `<span id="${id}"></span>`).join("")}${html}</div>`;
}

/**
 * Point in-page links at the preview itself. A srcdoc frame resolves "#x"
 * against the admin's address, so a click on a footnote or an equation
 * link loaded the admin page into the preview.
 */
export function framePageLinks(html: string): string {
  return html.replaceAll('href="#', 'href="about:srcdoc#');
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
  .lede{color:#9b968f}figure{margin:2rem 0}figcaption{text-align:center;font-size:.85rem;color:#85807a}
  .math-display{overflow-x:auto;margin:1.5rem 0}.math-display:target,figure:target{background:rgba(232,168,73,.15);border-radius:.375rem}
  .callout{margin:2rem 0;padding:1rem 1.25rem;border-left:3px solid #e8a849;border-radius:.5rem;background:rgba(232,168,73,.06)}
  .callout strong{display:block;font-size:.8rem}.callout-note{border-color:#7aa2f7}.callout-tip{border-color:#73c991}.callout-danger{border-color:#f7768e}
  .fn-ref a{font-size:.75em;text-decoration:none}.footnotes{margin-top:3rem;padding-top:1rem;border-top:1px solid #1a1a1e;font-size:.9rem;color:#9b968f}.footnotes h2{font-size:.75rem;border:0;margin-top:0}`;

/**
 * Approximate the build for the preview: MDX imports dropped, <Callout> and
 * <Figure> rewritten, footnotes collected. Code blocks are left exactly as
 * written (an "import numpy" line inside a fence is code, not MDX).
 */
export function previewSource(markdown: string): { markdown: string; footnotes: { label: string; text: string }[] } {
  const attr = (attrs: string, name: string) => {
    const match = attrs.match(new RegExp(`\\b${name}=(?:"([^"]*)"|'([^']*)')`));
    return match?.[1] ?? match?.[2] ?? "";
  };
  const escapeAttr = (value: string) => value.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);
  const definitions = new Map<string, string>();
  const order: string[] = [];
  let fence: string | null = null;
  const out: string[] = [];
  for (const line of markdown.split("\n")) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence) {
      if (marker && marker[0] === fence[0] && marker.length >= fence.length && line.trim() === marker) fence = null;
      out.push(line);
      continue;
    }
    if (marker) {
      fence = marker;
      out.push(line);
      continue;
    }
    if (/^(?:import|export)\s/.test(line)) continue;
    const definition = /^\[\^([^\]\s]+)\]:\s*(.*)$/.exec(line);
    if (definition?.[1]) {
      definitions.set(definition[1], definition[2] ?? "");
      continue;
    }
    out.push(
      line
        .replace(/<Callout\b([^>]*)>/g, (_, attrs: string) => {
          const type = attr(attrs, "type") || "note";
          const title = attr(attrs, "title") || { note: "참고", tip: "팁", warning: "주의", danger: "경고" }[type] || "참고";
          return `<div class="callout callout-${escapeAttr(type)}"><strong>${escapeAttr(title)}</strong>\n\n`;
        })
        .replace(/<\/Callout>/g, "\n\n</div>")
        .replace(/<Figure\b([^>]*?)\/>/g, (_, attrs: string) =>
          `<figure${figureId(attr(attrs, "caption")) ? ` id="${figureId(attr(attrs, "caption"))}"` : ""}><img src="${escapeAttr(attr(attrs, "src"))}" alt="${escapeAttr(attr(attrs, "alt"))}"><figcaption>${escapeAttr(attr(attrs, "caption"))}</figcaption></figure>`,
        )
        // Footnote references become numbered superscripts, as on the site.
        .replace(/\[\^([^\]\s]+)\](?!:)/g, (_match, label: string) => {
          if (!order.includes(label)) order.push(label);
          const n = order.indexOf(label) + 1;
          return `<sup class="fn-ref"><a href="#fn-${n}">${n}</a></sup>`;
        }),
    );
  }
  const footnotes = order.filter((label) => definitions.has(label)).map((label) => ({ label, text: definitions.get(label) ?? "" }));
  return { markdown: out.join("\n"), footnotes };
}
