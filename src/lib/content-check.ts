import { createProcessor } from "@mdx-js/mdx";
import katex from "katex";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkCjkFriendlyGfmStrikethrough from "remark-cjk-friendly-gfm-strikethrough";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { visit } from "unist-util-visit";
import type { Finding } from "./post-rules.ts";

/**
 * Checks that need the real Markdown parser rather than line regexes: the
 * body is parsed exactly as the build parses it (MDX or Markdown, GFM,
 * math, CJK-friendly emphasis), so the audit, `npm run check` and the
 * admin's pre-save check see what readers will see.
 *
 * - .mdx: syntax MDX rejects, `{…}` that would run as JavaScript, unknown
 *   components and bad <Callout>/<Figure> props.
 * - TeX that KaTeX can't render (the build would fail).
 * - Markup that didn't parse and would show literally (`**`, `~~`, an
 *   image whose path has spaces, a footnote without a definition).
 * - Bare URLs that swallow the Korean particle after them.
 * - Setext (underlined) h1 headings, and reference links outside the base.
 * - Active HTML: <script>, on…= handlers, javascript: URLs, and frames of
 *   this site. Posts share an origin with the admin, where the write
 *   token is typed, so script in a post is script next to the token.
 *
 * Kept apart from post-rules.ts so the admin loads the parser and KaTeX
 * lazily, only when it saves.
 */

export interface ContentCheckOptions {
  /** Added to body line numbers to give file line numbers. */
  lineOffset?: number;
  /** Parse as MDX (.mdx files) instead of Markdown. */
  mdx?: boolean;
  /** Site base path, e.g. "/blog/". */
  base?: string;
}

export const MDX_COMPONENTS = ["Callout", "Figure"] as const;
export const CALLOUT_TYPES = ["note", "tip", "warning", "danger"] as const;

const HANGUL = /[가-힣ㄱ-ㆎ]/;

interface Node {
  type: string;
  value?: string;
  url?: string;
  depth?: number;
  name?: string | null;
  attributes?: { type: string; name?: string; value?: unknown }[];
  children?: Node[];
  position?: { start: { line: number; offset?: number }; end: { line: number; offset?: number } };
}

export async function checkContent(body: string, options: ContentCheckOptions = {}): Promise<Finding[]> {
  const { lineOffset = 0, mdx = false, base = "/blog/" } = options;
  const findings: Finding[] = [];
  const add = (severity: Finding["severity"], node: Node | number, rule: string, message: string) => {
    const line = typeof node === "number" ? node : (node.position?.start.line ?? 0);
    findings.push({ severity, line: line ? line + lineOffset : 0, rule, message });
  };

  const processor = createProcessor({
    format: mdx ? "mdx" : "md",
    remarkPlugins: [remarkGfm, remarkCjkFriendly, remarkCjkFriendlyGfmStrikethrough, remarkMath],
  });
  let tree: Node;
  try {
    tree = processor.parse(body) as unknown as Node;
  } catch (error) {
    const e = error as { reason?: string; message?: string; line?: number; place?: { line?: number; start?: { line?: number } } };
    const line = e.line ?? e.place?.start?.line ?? e.place?.line ?? 0;
    add(
      "error",
      line,
      "mdx-syntax",
      `MDX can't parse this (${e.reason ?? e.message ?? String(error)}). In .mdx files write HTML comments as {/* … */}, self-close tags (<br />), use [text](url) instead of <url>, and escape a literal < or { with a backslash`,
    );
    return findings;
  }

  const lines = body.split("\n");

  visit(tree as never, (node: Node) => {
    switch (node.type) {
      case "mdxTextExpression":
      case "mdxFlowExpression": {
        const code = (node.value ?? "").trim();
        if (!/^\/\*[\s\S]*\*\/$/.test(code)) {
          add(
            "error",
            node,
            "mdx-expression",
            `{${code.length > 30 ? `${code.slice(0, 30)}…` : code}} runs as JavaScript in .mdx: the page shows its result, or the build fails. Write \\{ … \\} or put it in backticks`,
          );
        }
        break;
      }
      case "mdxJsxFlowElement":
      case "mdxJsxTextElement":
        checkJsx(node, add);
        break;
      case "math":
      case "inlineMath":
        try {
          katex.renderToString(node.value ?? "", { displayMode: node.type === "math", throwOnError: true, strict: "ignore" });
        } catch (error) {
          const reason = error instanceof Error ? error.message.replace(/^KaTeX parse error: /, "") : String(error);
          add("error", node, "tex", `KaTeX can't render this formula: ${reason}`);
        }
        break;
      case "text":
        checkLiteralMarkup(node, body, add);
        break;
      case "link":
        checkBareUrl(node, add);
        if (/^\s*(?:javascript|vbscript|data):/i.test(node.url ?? "")) {
          add("error", node, "active-html", `link to ${node.url?.split(":")[0]}: URL; posts may not run script`);
        }
        break;
      case "heading": {
        const line = node.position?.start.line ?? 0;
        // ATX "# title" is reported by the line rules; only the underlined
        // (setext) form is caught here.
        if (node.depth === 1 && line && !/^\s{0,3}#/.test(lines[line - 1] ?? "")) {
          add("error", node, "h1", "a line underlined with === is an <h1>; the post title is already the page's h1, use ## for sections");
        }
        break;
      }
      case "definition":
        if (node.url?.startsWith("/") && !node.url.startsWith("//") && !node.url.startsWith(base)) {
          add("error", node, "base-path", `reference link ${node.url} is missing the site base ${base} (write ${base}${node.url.slice(1)})`);
        }
        break;
      case "html":
        if (/<img\b/i.test(node.value ?? "") && !/\salt\s*=/i.test(node.value ?? "")) {
          add("error", node, "image-alt", "<img> without alt text");
        }
        checkActiveHtml(node.value ?? "", node, add);
        break;
    }
  });

  return findings;
}

type Add = (severity: Finding["severity"], node: Node, rule: string, message: string) => void;

function attribute(node: Node, name: string): { present: boolean; value: unknown } {
  const attr = node.attributes?.find((a) => a.type === "mdxJsxAttribute" && a.name === name);
  return { present: Boolean(attr), value: attr?.value };
}

const ACTIVE_ELEMENTS = new Set(["script", "object", "embed", "base", "meta", "link", "form"]);

/** Script-capable raw HTML in a Markdown body. */
function checkActiveHtml(html: string, node: Node, add: Add) {
  const element = /<(script|object|embed|base|meta|link|form)\b/i.exec(html);
  if (element) add("error", node, "active-html", `<${element[1]?.toLowerCase()}> isn't allowed in posts (they share an origin with the admin)`);
  if (/<[a-z][^>]*\son[a-z]+\s*=/i.test(html)) add("error", node, "active-html", "on…= event handlers aren't allowed in posts");
  if (/\s(?:href|src|action|formaction)\s*=\s*["']?\s*(?:javascript|vbscript):/i.test(html)) add("error", node, "active-html", "javascript: URLs aren't allowed in posts");
  const frame = /<iframe\b[^>]*\ssrc\s*=\s*["']?([^"'\s>]*)/i.exec(html);
  if (frame && !/^https:\/\//i.test(frame[1] ?? "")) {
    add("error", node, "active-html", "<iframe> must load an https:// address on another site (a page of this site in a frame shares the admin's origin)");
  }
}

function checkJsx(node: Node, add: Add) {
  const name = node.name;
  if (!name) return;
  const lower = name.toLowerCase();
  if (ACTIVE_ELEMENTS.has(lower)) {
    add("error", node, "active-html", `<${lower}> isn't allowed in posts (they share an origin with the admin)`);
    return;
  }
  for (const attr of node.attributes ?? []) {
    if (attr.type === "mdxJsxAttribute" && /^on[A-Za-z]/.test(attr.name ?? "")) {
      add("error", node, "active-html", "on…= event handlers aren't allowed in posts");
    }
    if (attr.type === "mdxJsxAttribute" && typeof attr.value === "string" && /^\s*(?:javascript|vbscript):/i.test(attr.value)) {
      add("error", node, "active-html", "javascript: URLs aren't allowed in posts");
    }
  }
  if (lower === "iframe") {
    const src = attribute(node, "src").value;
    if (typeof src === "string" && !/^https:\/\//i.test(src)) {
      add("error", node, "active-html", "<iframe> must load an https:// address on another site");
    }
  }
  if (/^[A-Z]/.test(name) && !(MDX_COMPONENTS as readonly string[]).includes(name)) {
    add("error", node, "mdx-component", `<${name}> is not a component this blog provides (${MDX_COMPONENTS.map((c) => `<${c}>`).join(", ")}); the build would fail`);
    return;
  }
  if (name === "Callout") {
    const { present, value } = attribute(node, "type");
    if (present && !(typeof value === "string" && (CALLOUT_TYPES as readonly string[]).includes(value))) {
      add("error", node, "mdx-component", `<Callout type> must be one of ${CALLOUT_TYPES.join(", ")}`);
    }
  }
  if (name === "Figure" || name === "img") {
    for (const required of name === "Figure" ? ["src", "alt"] : ["alt"]) {
      const { present, value } = attribute(node, required);
      // An expression ({…}) value can't be checked statically; accept it.
      if (!present || (typeof value === "string" && value.trim() === "")) {
        add("error", node, required === "alt" ? "image-alt" : "mdx-component", `<${name}> needs a non-empty ${required}`);
      }
    }
  }
}

function checkLiteralMarkup(node: Node, body: string, add: Add) {
  const text = node.value ?? "";
  // Markers the author escaped (\*\*) are meant to show; judge the source.
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  const source = start !== undefined && end !== undefined ? body.slice(start, end) : text;
  if (/!\[[^\]]*\]\([^)]*\s[^)]*\)/.test(source)) {
    add("error", node, "literal-markup", "an image path with spaces is shown as text, not an image; rename the file or wrap the path in <…>");
  } else if (/(?<!\\)\*\*|(?<!\\)~~/.test(source)) {
    add("warning", node, "literal-markup", "`**` or `~~` is shown literally here (emphasis that didn't close); check the markers, or escape them with \\");
  }
  if (/(?<!\\)\[\^[^\]\s]+\]/.test(source)) {
    add("warning", node, "literal-markup", "a footnote reference [^…] without a matching definition is shown as text");
  }
}

/**
 * A bare URL runs until whitespace, so `https://site.com를` links to a
 * host that doesn't exist and `(https://x/y)에서` swallows the ")".
 */
function checkBareUrl(node: Node, add: Add) {
  const child = node.children?.length === 1 ? node.children[0] : undefined;
  const text = child?.type === "text" ? (child.value ?? "") : "";
  const url = node.url ?? "";
  const literal = text && (url === text || url === `http://${text}` || url === `mailto:${text}`);
  if (!literal || url.startsWith("mailto:")) return;
  const host = /^(?:https?:\/\/)?([^/?#]*)/.exec(text)?.[1] ?? "";
  if (HANGUL.test(host) || /\)[가-힣]/.test(text)) {
    add("error", node, "bare-url", `the link ${text} swallows the Korean text after it; put a space after the URL or write [text](url)`);
  } else if (HANGUL.test(text.slice(-1))) {
    add("warning", node, "bare-url", `the link ${text} ends in Hangul; if that is a particle (를, 에서, 입니다…) put a space after the URL or write [text](url)`);
  }
}
