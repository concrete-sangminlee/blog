import { createProcessor } from "@mdx-js/mdx";
import katex from "katex";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkCjkFriendlyGfmStrikethrough from "remark-cjk-friendly-gfm-strikethrough";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { visit } from "unist-util-visit";
import { equationId, figureId, plainTag, TEX_TAG } from "./anchors.ts";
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
 * - Equation (`\tag{…}`) and figure ("그림 N") numbers used twice, and
 *   `#eq-…`/`#fig-…` links to numbers the post doesn't have.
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
      `MDX 문법 오류입니다(${e.reason ?? e.message ?? String(error)}). .mdx에서는 HTML 주석을 {/* … */}로, 태그를 <br />처럼 닫아서, <주소> 대신 [글자](주소)로 쓰고, 글자 그대로의 < 나 { 앞에는 \\를 붙이세요`,
    );
    return findings;
  }

  const lines = body.split("\n");
  const numbered = new Numbered(add);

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
            `.mdx에서 {${code.length > 30 ? `${code.slice(0, 30)}…` : code}}는 JavaScript로 실행되어 결과가 대신 나오거나 빌드가 실패합니다. 글자로 쓰려면 \\{ … \\}나 백틱으로 감싸 쓰세요`,
          );
        }
        break;
      }
      case "mdxJsxFlowElement":
      case "mdxJsxTextElement":
        checkJsx(node, add);
        if (typeof attribute(node, "id").value === "string") numbered.declare(String(attribute(node, "id").value));
        if (node.name === "Figure") {
          const caption = attribute(node, "caption").value;
          if (typeof caption === "string") numbered.figure(caption, node);
        }
        break;
      case "math":
      case "inlineMath":
        try {
          katex.renderToString(node.value ?? "", { displayMode: node.type === "math", throwOnError: true, strict: "ignore" });
        } catch (error) {
          const reason = error instanceof Error ? error.message.replace(/^KaTeX parse error: /, "") : String(error);
          add("error", node, "tex", `KaTeX가 이 수식을 그리지 못합니다: ${reason}`);
        }
        if (node.type === "math") numbered.equation(node.value ?? "", node);
        break;
      case "text":
        checkLiteralMarkup(node, body, add);
        break;
      case "link":
        checkBareUrl(node, add);
        numbered.link(node);
        if (/^\s*(?:javascript|vbscript|data):/i.test(node.url ?? "")) {
          add("error", node, "active-html", `${node.url?.split(":")[0]}: 주소로 가는 링크는 쓸 수 없습니다(글에서 스크립트가 실행됨)`);
        }
        break;
      case "heading": {
        const line = node.position?.start.line ?? 0;
        // ATX "# title" is reported by the line rules; only the underlined
        // (setext) form is caught here.
        if (node.depth === 1 && line && !/^\s{0,3}#/.test(lines[line - 1] ?? "")) {
          add("error", node, "h1", "=== 밑줄을 그은 줄은 가장 큰 제목(h1)이 됩니다. 절 제목은 \"## \"로 쓰세요");
        }
        break;
      }
      case "definition":
        if (node.url?.startsWith("/") && !node.url.startsWith("//") && !node.url.startsWith(base)) {
          add("error", node, "base-path", `참조 링크 ${node.url}에 사이트 경로 ${base}가 빠졌습니다(${base}${node.url.slice(1)}로 쓰세요)`);
        }
        break;
      case "html":
        if (/<img\b/i.test(node.value ?? "") && !/\salt\s*=/i.test(node.value ?? "")) {
          add("error", node, "image-alt", "<img>에 설명(alt)이 없습니다");
        }
        checkActiveHtml(node.value ?? "", node, add);
        numbered.html(node.value ?? "");
        break;
    }
  });

  numbered.finish();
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
  if (element) add("error", node, "active-html", `글에는 <${element[1]?.toLowerCase()}>를 쓸 수 없습니다(글 페이지는 admin과 같은 출처라 토큰이 위험해집니다)`);
  if (/<[a-z][^>]*\son[a-z]+\s*=/i.test(html)) add("error", node, "active-html", "글에는 on…= 이벤트 속성을 쓸 수 없습니다(스크립트가 실행됨)");
  if (/\s(?:href|src|action|formaction)\s*=\s*["']?\s*(?:javascript|vbscript):/i.test(html)) add("error", node, "active-html", "글에는 javascript: 주소를 쓸 수 없습니다");
  const frame = /<iframe\b[^>]*\ssrc\s*=\s*["']?([^"'\s>]*)/i.exec(html);
  if (frame && !/^https:\/\//i.test(frame[1] ?? "")) {
    add("error", node, "active-html", "<iframe>은 다른 사이트의 https:// 주소만 띄울 수 있습니다(이 사이트의 페이지를 띄우면 admin과 같은 출처가 됨)");
  }
}

function checkJsx(node: Node, add: Add) {
  const name = node.name;
  if (!name) return;
  const lower = name.toLowerCase();
  if (ACTIVE_ELEMENTS.has(lower)) {
    add("error", node, "active-html", `글에는 <${lower}>를 쓸 수 없습니다(글 페이지는 admin과 같은 출처라 토큰이 위험해집니다)`);
    return;
  }
  for (const attr of node.attributes ?? []) {
    if (attr.type === "mdxJsxAttribute" && /^on[A-Za-z]/.test(attr.name ?? "")) {
      add("error", node, "active-html", "글에는 on…= 이벤트 속성을 쓸 수 없습니다(스크립트가 실행됨)");
    }
    if (attr.type === "mdxJsxAttribute" && typeof attr.value === "string" && /^\s*(?:javascript|vbscript):/i.test(attr.value)) {
      add("error", node, "active-html", "글에는 javascript: 주소를 쓸 수 없습니다");
    }
  }
  if (lower === "iframe") {
    const src = attribute(node, "src").value;
    if (typeof src === "string" && !/^https:\/\//i.test(src)) {
      add("error", node, "active-html", "<iframe>은 다른 사이트의 https:// 주소만 띄울 수 있습니다");
    }
  }
  if (/^[A-Z]/.test(name) && !(MDX_COMPONENTS as readonly string[]).includes(name)) {
    add("error", node, "mdx-component", `<${name}>는 이 블로그에 없는 컴포넌트입니다(쓸 수 있는 것: ${MDX_COMPONENTS.map((c) => `<${c}>`).join(", ")}). 이대로면 빌드가 실패합니다`);
    return;
  }
  if (name === "Callout") {
    const { present, value } = attribute(node, "type");
    if (present && !(typeof value === "string" && (CALLOUT_TYPES as readonly string[]).includes(value))) {
      add("error", node, "mdx-component", `<Callout type>은 ${CALLOUT_TYPES.join(", ")} 중 하나여야 합니다`);
    }
  }
  if (name === "Figure" || name === "img") {
    for (const required of name === "Figure" ? ["src", "alt"] : ["alt"]) {
      const { present, value } = attribute(node, required);
      // An expression ({…}) value can't be checked statically; accept it.
      if (!present || (typeof value === "string" && value.trim() === "")) {
        add("error", node, required === "alt" ? "image-alt" : "mdx-component", `<${name}>에 ${required === "alt" ? "설명(alt)" : required}이(가) 필요합니다`);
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
    add("error", node, "literal-markup", "공백이 든 이미지 경로는 이미지가 아니라 글자로 나옵니다. 파일 이름을 바꾸거나 경로를 <…>로 감싸 주세요");
  } else if (/(?<!\\)\*\*|(?<!\\)~~/.test(source)) {
    add("warning", node, "literal-markup", "닫히지 않은 `**`나 `~~`가 글자 그대로 나옵니다. 기호를 확인하거나, 글자로 쓰려면 앞에 \\를 붙이세요");
  }
  if (/(?<!\\)\[\^[^\]\s]+\]/.test(source)) {
    add("warning", node, "literal-markup", "정의가 없는 각주 [^…]는 글자 그대로 나옵니다. 아래에 [^…]: 내용을 추가하세요");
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
    add("error", node, "bare-url", `주소 ${text}가 뒤의 한글까지 링크로 삼켜 깨진 링크가 됩니다. 주소 뒤에 한 칸 띄우거나 [글자](주소)로 쓰세요`);
  } else if (HANGUL.test(text.slice(-1))) {
    add("warning", node, "bare-url", `주소 ${text}가 한글로 끝납니다. 조사(를, 에서, 입니다…)라면 주소 뒤에 한 칸 띄우거나 [글자](주소)로 쓰세요`);
  }
}

/**
 * Numbered equations and figures: each number once, and every in-post
 * link to `#eq-…`/`#fig-…` lands on one of them (check:dist would
 * otherwise fail the deploy on a dangling anchor).
 */
class Numbered {
  private readonly ids = new Set<string>();
  private readonly links: { id: string; node: Node }[] = [];
  /** A tag whose TeX isn't plain text gets an id we can't predict here. */
  private opaqueTag = false;

  private readonly add: Add;

  constructor(add: Add) {
    this.add = add;
  }

  equation(tex: string, node: Node) {
    for (const [, label = ""] of tex.matchAll(TEX_TAG)) {
      if (!plainTag(label)) {
        this.opaqueTag = true;
        continue;
      }
      const id = equationId(label);
      if (id) this.claim(id, node, `식 번호 (${label.trim()})`);
    }
  }

  figure(caption: string, node: Node) {
    const id = figureId(caption);
    if (id) this.claim(id, node, `그림 번호 ${id.slice(4)}`);
  }

  /** An id written by hand (`<div id="eq-a">`) is a valid target too. */
  declare(id: string) {
    this.ids.add(id);
  }

  html(html: string) {
    for (const [, id = ""] of html.matchAll(/\bid\s*=\s*["']([^"']+)["']/gi)) this.declare(id);
  }

  link(node: Node) {
    let target = node.url ?? "";
    if (!/^#(?:eq|fig)-/.test(target)) return;
    try {
      target = decodeURIComponent(target);
    } catch {
      /* keep it as written */
    }
    this.links.push({ id: target.slice(1), node });
  }

  finish() {
    for (const { id, node } of this.links) {
      if (this.ids.has(id) || (id.startsWith("eq-") && this.opaqueTag)) continue;
      const kind = id.startsWith("eq-") ? "\\tag{…}로 번호를 붙인 식" : "캡션이 \"그림 N\"으로 시작하는 <Figure>";
      this.add("error", node, "anchor", `#${id}로 가는 링크가 있지만 이 글에 그 번호가 없습니다. ${kind}이 있어야 합니다`);
    }
  }

  private claim(id: string, node: Node, what: string) {
    if (this.ids.has(id)) {
      this.add("error", node, "anchor", `${what}이(가) 두 번 쓰였습니다. 링크가 한쪽으로만 가니 번호를 하나로 정리하세요`);
    }
    this.ids.add(id);
  }
}
