import { createProcessor, nodeTypes } from "@mdx-js/mdx";
import Slugger from "github-slugger";
import { raw } from "hast-util-raw";
import katex from "katex";
import { toHast } from "mdast-util-to-hast";
import { SKIP, visit } from "unist-util-visit";
import { VFile } from "vfile";
import { SITE } from "../data/site.config.ts";
import { equationId, figureId, plainTag, tableId, TEX_TAG } from "./anchors.ts";
import { decoded, hasFragment, PAGE_IDS, resolveSiteUrl, type SiteLink } from "./links.ts";
import { SYNTAX_PLUGINS } from "./markdown/syntax.ts";
import { INLINE_MATH, type Finding } from "./post-rules.ts";

/**
 * Checks that need the real Markdown parser rather than line regexes: the
 * body is parsed exactly as the build parses it (MDX or Markdown, with
 * the plugins of markdown/syntax.ts), so the audit, `npm run check` and
 * the admin's pre-save check see what readers will see.
 *
 * - .mdx: syntax MDX rejects, import/export and `{…}` that would run as
 *   JavaScript, unknown components and bad <Callout>/<Figure> props, and
 *   indented lines that would be a code block in .md but are text here.
 * - .md: <Callout> and <Figure>, which only .mdx turns into components,
 *   and words in angle brackets that vanish as unknown tags.
 * - Prices whose "$" the parser pairs up as math.
 * - TeX that KaTeX can't render (the build would fail), TeX the parser
 *   drops, and `|` that splits a table's cells or drops them.
 * - Markup that didn't parse and would show literally (`**`, `~~`, an
 *   image whose path has spaces, a footnote without a definition).
 * - Bare URLs that swallow the Korean particle after them.
 * - h1 headings the line rules can't see (underlined, quoted, <h1>).
 * - Links and images that would break the build or check:dist: outside
 *   the base, relative, without the trailing slash, to a #section the
 *   post doesn't have; <img> without a size.
 * - Ids used twice: equation (`\tag{…}`), figure ("그림 N") and table
 *   ("표 N.") numbers, and headings that collide with an id of the page
 *   itself.
 * - Active HTML: <script>, on…= handlers, javascript: URLs, srcdoc,
 *   frames of this site, and elements whose content a browser reads as
 *   text (<style>, <noscript>, …), where markup can hide from this check.
 *   Posts share an origin with the admin, where the write token is typed,
 *   so script in a post is script next to the token.
 *
 * Problems only a published page has (links, ids, image sizes) are
 * warnings in a draft, which isn't built.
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
  /** Draft posts get warnings for what only a published page needs. */
  draft?: boolean;
}

export interface ContentReport {
  findings: Finding[];
  /** Links to other pages and files of this site; checkSiteLinks() checks them. */
  links: SiteLink[];
  /**
   * Every id in the post's body, for `/blog/<post>/#id` links from other
   * posts. Null when they can't all be known.
   */
  ids: ReadonlySet<string> | null;
}

export const MDX_COMPONENTS = ["Callout", "Figure"] as const;
export const CALLOUT_TYPES = ["note", "tip", "warning", "danger"] as const;

const HANGUL = /[가-힣ㄱ-ㆎ]/;

interface Attribute {
  type: string;
  name?: string;
  value?: unknown;
}

interface Node {
  type: string;
  value?: string;
  url?: string;
  depth?: number;
  lang?: string | null;
  meta?: string | null;
  name?: string | null;
  tagName?: string;
  properties?: Record<string, unknown>;
  attributes?: Attribute[];
  children?: Node[];
  position?: { start: { line: number; offset?: number }; end: { line: number; offset?: number } } | undefined;
}

export async function checkContent(body: string, options: ContentCheckOptions = {}): Promise<Finding[]> {
  return (await inspectContent(body, options)).findings;
}

export async function inspectContent(body: string, options: ContentCheckOptions = {}): Promise<ContentReport> {
  const { lineOffset = 0, mdx = false, draft = false } = options;
  const base = `${(options.base ?? "/blog/").replace(/\/$/, "")}/`;
  const findings: Finding[] = [];
  const links: SiteLink[] = [];
  const add: Add = (severity, node, rule, message) => {
    const line = typeof node === "number" ? node : (node.position?.start.line ?? 0);
    findings.push({
      severity: severity === "publish" ? (draft ? "warning" : "error") : severity,
      line: line ? line + lineOffset : 0,
      rule,
      message,
    });
  };

  const processor = createProcessor({
    format: mdx ? "mdx" : "md",
    remarkPlugins: SYNTAX_PLUGINS,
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
    return { findings, links, ids: null };
  }

  const lines = body.split("\n");
  const anchors = new Anchors(add);

  visit(renderedTree(tree, body, mdx) as never, (node: Node) => {
    const tag = readTag(node);
    if (!tag) return;
    checkActiveTag(tag, add);
    if (tag.jsx) checkJsx(tag, add);
    checkElement(tag, base, add);

    // <Callout> and <Figure> don't put an id="…" on the page.
    const id = isComponent(tag) ? undefined : tag.attributes.get("id");
    if (id) anchors.claim(id, node, /^h[1-6]$/.test(tag.name) ? "절 제목의 주소" : "id");
    if (tag.name === "Figure") {
      const number = figureId(tag.attributes.get("caption"));
      if (number) anchors.claim(number, node, `그림 번호 ${number.slice(4)}`);
    }

    for (const url of tagUrls(tag)) {
      const target = resolveSiteUrl(url, base);
      if (target.kind === "section") anchors.link(target.id, node);
      if (target.kind === "page") links.push({ ...target, line: (node.position?.start.line ?? 0) + lineOffset, measured: isMeasured(tag) });
      if (target.kind !== "problem") continue;
      // Astro resolves a relative Markdown image as a file next to the post
      // and stops the build, drafts included.
      const breaksBuild = target.rule === "relative-url" && tag.name === "img" && tag.attributes.has("datamarkdown");
      add(breaksBuild ? "error" : "publish", node, target.rule, target.message);
    }
  });

  visit(tree as never, (node: Node, index: number | undefined, parent: Node | undefined) => {
    switch (node.type) {
      case "mdxTextExpression":
      case "mdxFlowExpression": {
        const code = (node.value ?? "").trim();
        // Comments only: code between two of them ({/* a */ run() /* b */}) still runs.
        if (!code.startsWith("/*") || code.replace(/\/\*[\s\S]*?\*\//g, "").trim() !== "") {
          add(
            "error",
            node,
            "mdx-expression",
            `.mdx에서 {${code.length > 30 ? `${code.slice(0, 30)}…` : code}}는 JavaScript로 실행되어 결과가 대신 나오거나 빌드가 실패합니다. 글자로 쓰려면 \\{ … \\}나 백틱으로 감싸 쓰세요`,
          );
        }
        break;
      }
      case "mdxjsEsm":
        add(
          "error",
          node,
          "mdx-expression",
          "글에서는 import/export를 쓸 수 없습니다(빌드 때 JavaScript로 실행됨). <Callout>과 <Figure>는 import 없이 쓸 수 있으니 이 줄을 지우고, 코드라면 ``` 블록에 넣으세요",
        );
        break;
      case "code":
        // rehype-katex draws ```math fences as display formulas too.
        if (node.lang === "math") checkTex(node, true, add, anchors);
        break;
      case "math":
        if (node.meta?.trim()) {
          add("error", node, "tex", `여는 $$와 같은 줄에 쓴 수식(${node.meta.trim()})은 글에서 사라집니다. $$ 다음 줄부터 쓰세요`);
        }
        checkTex(node, true, add, anchors);
        break;
      case "inlineMath":
        checkTex(node, false, add, anchors);
        break;
      case "table": {
        checkTable(node, body, add);
        // rehype-prose makes this paragraph the table's caption.
        const above = index ? parent?.children?.[index - 1] : undefined;
        const number = above?.type === "paragraph" ? tableId(plainText(above)) : null;
        if (number) anchors.claim(number, node, `표 번호 ${number.slice(4)}`);
        break;
      }
      case "html": {
        const html = (node.value ?? "").replace(/<!--[\s\S]*?-->/g, (comment) => comment.replace(/[^\n]/g, " "));
        const component = /<(Callout|Figure)\b/.exec(html)?.[1];
        if (component) {
          const instead = component === "Figure" ? "그림이 나오지 않습니다. ![설명](주소)로" : "상자 없이 글자만 나옵니다. > 인용으로";
          add("publish", node, "mdx-component", `<${component}>는 .mdx 글에서만 동작합니다. .md에서는 ${instead} 쓰거나, 파일 확장자를 .mdx로 바꾸세요`);
        }
        checkUnclosedTags(html, node, body, add);
        break;
      }
      case "paragraph":
      case "tableCell":
        checkDollars(node, body, add);
        break;
      case "text":
        checkLiteralMarkup(node, body, add);
        break;
      case "link":
        checkBareUrl(node, add);
        break;
      case "image":
        // Astro runs decodeURI() on the address and stops the build.
        if (!decodable(node.url ?? "")) {
          add("error", node, "image-url", `이미지 주소 ${node.url}의 %를 읽을 수 없어 빌드가 실패합니다. 파일 이름에서 %를 빼거나 %25로 쓰세요`);
        }
        break;
      case "heading": {
        checkDollars(node, body, add);
        const line = lines[(node.position?.start.line ?? 0) - 1] ?? "";
        // A plain "# title" line is reported by the line rules.
        if (node.depth === 1 && !/^ {0,3}#[ \t]+\S/.test(line)) {
          const atx = body[node.position?.start.offset ?? 0] === "#";
          add(
            "error",
            node,
            "h1",
            `${atx ? '"# "로 시작하는 줄은' : "=== 밑줄을 그은 줄은"} 가장 큰 제목(h1)이 됩니다. 절 제목은 "## "로 쓰세요`,
          );
        }
        break;
      }
    }
  });

  if (mdx) {
    for (const node of tree.children ?? []) {
      if (node.type !== "paragraph" || !/^(?: {4}| {0,3}\t)/.test(lines[(node.position?.start.line ?? 0) - 1] ?? "")) continue;
      add("warning", node, "literal-markup", ".mdx에서는 네 칸 들여쓴 줄이 코드 블록이 되지 않고 본문으로 나옵니다. 코드라면 ``` 블록에 넣고, 본문이라면 들여쓰기를 지우세요");
    }
  }

  anchors.finish();
  findings.sort((a, b) => a.line - b.line);
  return { findings, links, ids: anchors.opaqueTag ? null : anchors.ids };
}

/**
 * The body as the build turns it into HTML: Markdown to hast, heading ids
 * from Astro's rule, then (in .md) the raw HTML parsed together with
 * everything around it, so entities, quoted ">" and tags split over
 * several blocks read the way a browser reads them.
 */
function renderedTree(tree: Node, body: string, mdx: boolean): Node {
  const root = toHast(tree as never, { allowDangerousHtml: true, passThrough: mdx ? [...nodeTypes] : [] }) as unknown as Node;
  const slugger = new Slugger();
  visit(root as never, "element", (node: Node) => {
    node.properties ??= {};
    // Told apart from tags the author wrote: the build sizes only these
    // images, and "# title" lines have a message of their own.
    if (node.tagName === "img" || node.tagName === "h1") node.properties["dataMarkdown"] = "";
    if (!/^h[1-6]$/.test(node.tagName ?? "") || typeof node.properties["id"] === "string") return;
    let text = "";
    visit(node as never, (child: Node) => {
      if (child.type === "raw" && /^\n?<.*>\n?$/.test(child.value ?? "")) return;
      if (["text", "raw", "mdxTextExpression"].includes(child.type)) text += child.value ?? "";
    });
    node.properties["id"] = slugger.slug(text);
  });
  return mdx ? root : (raw(root as never, { file: new VFile(body) }) as unknown as Node);
}

/** What a reader sees of a paragraph; a tag in a .md post is a node of its own. */
function plainText(node: Node): string {
  return node.type === "html" ? "" : (node.value ?? (node.children ?? []).map(plainText).join(""));
}

type Add = (severity: Finding["severity"] | "publish", node: Node | number, rule: string, message: string) => void;

/** An HTML tag or component in the body, whichever syntax it came from. */
interface Tag {
  name: string;
  node: Node;
  /** Written as JSX (.mdx) rather than Markdown or HTML. */
  jsx: boolean;
  /**
   * By lowercase name without ":" ("xlink:href" is xlinkhref, "set:html"
   * is sethtml). Undefined for a {…} value that isn't a plain literal.
   */
  attributes: Map<string, string | undefined>;
  /**
   * An attribute written twice under names this map can't tell apart
   * (href and HREF, href and hr:ef). The browser reads the first or a
   * different one, so the value checked here isn't the one that counts.
   */
  repeated: string | undefined;
}

const isComponent = (tag: Tag) => tag.jsx && /^[A-Z]/.test(tag.name);

/** Whether the build looks up this image's size: ![…](…), and a <Figure> that doesn't give both. */
const isMeasured = ({ name, jsx, attributes }: Tag) =>
  attributes.has("datamarkdown") || (jsx && name === "Figure" && !(attributes.has("width") && attributes.has("height")));

const attributeKey = (name: string) => name.toLowerCase().replace(":", "");

function readTag(node: Node): Tag | null {
  const attributes = new Map<string, string | undefined>();
  let repeated: string | undefined;
  const set = (name: string, value: string | undefined) => {
    const key = attributeKey(name);
    if (attributes.has(key)) repeated ??= name;
    attributes.set(key, value);
  };
  if (node.type === "element") {
    for (const [name, value] of Object.entries(node.properties ?? {})) {
      if (value === null || value === undefined || value === false) continue;
      set(name, value === true ? "" : Array.isArray(value) ? value.join(" ") : String(value));
    }
    return { name: node.tagName ?? "", node, jsx: false, attributes, repeated };
  }
  if (!/^mdxJsx(?:Flow|Text)Element$/.test(node.type) || !node.name) return null;
  for (const attribute of node.attributes ?? []) {
    if (attribute.type === "mdxJsxAttribute") set(attribute.name ?? "", literalValue(attribute.value));
  }
  return { name: node.name, node, jsx: true, attributes, repeated };
}

interface Estree {
  type: string;
  [key: string]: unknown;
}

function attributeProgram(value: unknown): Estree | null {
  return (value as { data?: { estree?: Estree } } | null)?.data?.estree ?? null;
}

/** `"x"`, `{"x"}`, `` {`x`} `` and `{600}` are literals; other {…} give undefined. */
function literalValue(value: unknown): string | undefined {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  const statement = (attributeProgram(value)?.["body"] as Estree[] | undefined)?.[0];
  const expression = statement?.["expression"] as Estree | undefined;
  if (expression?.type === "Literal") return String(expression["value"]);
  if (expression?.type === "TemplateLiteral" && (expression["expressions"] as unknown[]).length === 0) {
    return (expression["quasis"] as { value: { cooked?: string } }[])[0]?.value.cooked;
  }
  return undefined;
}

/** The first variable a {…} value reads. A post defines none, so the build fails on it. */
function undefinedName(program: unknown): string | null {
  if (Array.isArray(program)) {
    for (const item of program) {
      const name = undefinedName(item);
      if (name) return name;
    }
    return null;
  }
  if (typeof program !== "object" || program === null) return null;
  const node = program as Estree;
  if (node.type === "Identifier" || node.type === "JSXIdentifier") return node["name"] === "undefined" ? null : String(node["name"]);
  for (const [key, child] of Object.entries(node)) {
    // `{border: 0}` and `a.border` name a property, not a variable.
    if ((key === "key" || key === "property") && !node["computed"]) continue;
    const name = undefinedName(child);
    if (name) return name;
  }
  return null;
}

/** A {…} value that runs no code: a number, a string or a boolean, and with `nested` also arrays and objects of them. */
function plainData(expression: unknown, nested: boolean): boolean {
  const node = expression as Estree | null | undefined;
  switch (node?.type) {
    case "Literal":
      return true;
    case "TemplateLiteral":
      return (node["expressions"] as unknown[]).length === 0;
    case "UnaryExpression":
      return plainData(node["argument"], nested);
    case "BinaryExpression":
    case "LogicalExpression":
      return plainData(node["left"], nested) && plainData(node["right"], nested);
    case "ArrayExpression":
      return nested && (node["elements"] as unknown[]).every((element) => element === null || plainData(element, nested));
    case "ObjectExpression":
      return (
        nested &&
        (node["properties"] as Estree[]).every(
          (property) =>
            property.type === "Property" && property["kind"] === "init" && !property["computed"] && !property["method"] && plainData(property["value"], nested),
        )
      );
    default:
      return false;
  }
}

const ACTIVE_ELEMENTS = new Set(["script", "object", "embed", "base", "meta", "link", "form", "template"]);
/**
 * A browser reads what is inside these as text up to the closing tag
 * (<noscript> too: its scripting is on), and the build writes that text,
 * or a "</style>" inside an attribute or comment, as it is. The element
 * then ends early and what follows is live markup this check never saw.
 * Banned by name wherever they are: inside <svg> or <math> the two parsers
 * disagree about which of them is text.
 */
const RAW_TEXT_ELEMENTS = new Set(["style", "noscript", "xmp", "noembed", "noframes", "plaintext", "title", "textarea"]);
// The last three let an SVG <animate> or <set> write an href.
const URL_ATTRIBUTES = ["href", "src", "action", "formaction", "xlinkhref", "to", "from", "values"];

/** Script-capable HTML. */
function checkActiveTag(tag: Tag, add: Add) {
  const { node, attributes } = tag;
  const name = tag.name.toLowerCase();
  if (ACTIVE_ELEMENTS.has(name)) {
    add("error", node, "active-html", `글에는 <${name}>를 쓸 수 없습니다(글 페이지는 admin과 같은 출처라 토큰이 위험해집니다)`);
    return;
  }
  if (RAW_TEXT_ELEMENTS.has(name)) {
    add("error", node, "active-html", `글에는 <${name}>를 쓸 수 없습니다(안에 쓴 글자가 브라우저에서 태그로 읽혀 스크립트가 실행될 수 있음). 이 태그를 지우고 내용은 본문에 쓰세요. SVG 그림은 파일로 올려 ![설명](주소)로 넣으세요`);
    return;
  }
  // Raw text too, but an empty frame of another site is an allowed embed.
  if (name === "iframe" && node.children?.some((child) => child.type !== "text" || child.value?.trim())) {
    add("error", node, "active-html", "<iframe>과 </iframe> 사이에는 아무것도 쓰지 마세요(브라우저에서 태그로 읽혀 스크립트가 실행될 수 있음)");
  }
  if (tag.repeated) {
    add("error", node, "active-html", `<${name}>에 ${tag.repeated} 속성이 이름만 조금 달리(대소문자, :) 두 번 있어, 브라우저가 읽는 쪽을 점검할 수 없습니다. 하나만 남기세요`);
  }
  if ([...attributes.keys()].some((key) => /^on[a-z]/.test(key))) {
    add("error", node, "active-html", "글에는 on…= 이벤트 속성을 쓸 수 없습니다(스크립트가 실행됨)");
  }
  for (const [key, label] of [["srcdoc", "srcdoc"], ["sethtml", "set:html"], ["settext", "set:text"]] as const) {
    if (attributes.has(key)) add("error", node, "active-html", `글에는 ${label} 속성을 쓸 수 없습니다(안의 HTML이 점검 없이 실행됨). 내용을 본문에 직접 쓰세요`);
  }
  for (const key of URL_ATTRIBUTES) {
    if (!attributes.has(key) || isComponent(tag)) continue;
    const value = attributes.get(key);
    if (value === undefined) {
      add("error", node, "active-html", `<${name}>의 주소(${key})는 {…}로 계산하지 말고 따옴표로 직접 쓰세요(점검할 수 없음)`);
      continue;
    }
    // An animation's `values` lists several, split by ";".
    for (const address of key === "values" ? value.split(";") : [value]) {
      // Browsers ignore whitespace and control characters in a scheme.
      const scheme = /^(javascript|vbscript|data):/i.exec(address.replace(/[\u0000-\u0020]/g, ""))?.[1]?.toLowerCase();
      if (scheme && (scheme !== "data" || key !== "src")) {
        add("error", node, "active-html", `${scheme}: 주소로 가는 링크는 쓸 수 없습니다(글에서 스크립트가 실행됨)`);
        break;
      }
    }
  }
  if (name === "iframe" && attributes.get("src") !== undefined && !framesOtherSite(attributes.get("src") ?? "")) {
    add("error", node, "active-html", "<iframe>은 다른 사이트의 https:// 주소만 띄울 수 있습니다(이 사이트의 페이지를 띄우면 admin과 같은 출처가 됨)");
  }
}

/** Resolved as the browser would, so "https:/blog/admin/" counts as this site. */
function framesOtherSite(src: string): boolean {
  try {
    const url = new URL(src, SITE.origin);
    return url.protocol === "https:" && url.origin !== SITE.origin;
  } catch {
    return false;
  }
}

function checkJsx({ name, node, attributes }: Tag, add: Add) {
  if (ACTIVE_ELEMENTS.has(name.toLowerCase())) return;
  if (/^[A-Z]|\./.test(name) && !(MDX_COMPONENTS as readonly string[]).includes(name)) {
    add("error", node, "mdx-component", `<${name}>는 이 블로그에 없는 컴포넌트입니다(쓸 수 있는 것: ${MDX_COMPONENTS.map((c) => `<${c}>`).join(", ")}). 이대로면 빌드가 실패합니다`);
    return;
  }
  for (const attribute of node.attributes ?? []) {
    if (attribute.type === "mdxJsxExpressionAttribute") {
      add("error", node, "active-html", `<${name}>에 {...} 펼침 속성을 쓸 수 없습니다. 속성을 하나씩 따옴표로 쓰세요`);
      continue;
    }
    if (/^on/i.test(attribute.name ?? "")) continue; // reported as active HTML
    if (attribute.name === "children") {
      // Astro draws an object here ({"astro:jsx": true, type: "script", …}) as a real tag.
      add("error", node, "active-html", `<${name}>에 children 속성을 쓸 수 없습니다(안의 태그가 점검 없이 실행됨). 내용은 <${name}>와 </${name}> 사이에 쓰세요`);
      continue;
    }
    if (typeof attribute.value !== "object" || attribute.value === null) continue; // "…" or no value
    const expression = (attributeProgram(attribute.value)?.["body"] as Estree[] | undefined)?.[0]?.["expression"];
    const missing = undefinedName(expression);
    if (missing) {
      add("error", node, "mdx-expression", `<${name}>의 ${attribute.name}에 쓴 ${missing}은(는) 글에 없는 변수라 빌드가 실패합니다. {…} 대신 따옴표로 값을 직접 쓰세요`);
    } else if (!plainData(expression, attribute.name === "style")) {
      // No variable, but still code: [].constructor.constructor("…")() runs
      // in the build. Only style takes an object; in a caption one stops it.
      const example = attribute.name === "style" ? "{{border: 0}}처럼" : "따옴표나 {600}처럼";
      add("error", node, "mdx-expression", `<${name}>의 ${attribute.name}에 쓴 {…}는 빌드 때 JavaScript로 실행됩니다. 값은 ${example} 숫자와 글자로만 쓰세요`);
    }
  }
  if (name === "Callout" && attributes.has("type") && !(CALLOUT_TYPES as readonly string[]).includes(attributes.get("type") ?? "")) {
    add("error", node, "mdx-component", `<Callout type>은 ${CALLOUT_TYPES.join(", ")} 중 하나여야 합니다`);
  }
  const plain = name === "Figure" ? "caption" : name === "Callout" ? "title" : null;
  if (plain && INLINE_MATH.test(attributes.get(plain) ?? "")) {
    const advice = name === "Figure" ? 'caption에는 번호만 두고 수식이 든 설명은 <Figure …>와 </Figure> 사이에' : "수식은 <Callout> 안의 본문에";
    add("warning", node, "literal-markup", `<${name}>의 ${plain}에 쓴 수식은 $까지 글자 그대로 나옵니다. ${advice} 쓰세요`);
  }
  if (name === "Figure" || name === "img") {
    for (const required of name === "Figure" ? ["src", "alt"] : ["alt"]) {
      // A computed {…} value can't be checked statically; accept it.
      if (!attributes.has(required) || attributes.get(required)?.trim() === "") {
        add("error", node, required === "alt" ? "image-alt" : "mdx-component", `<${name}>에 ${required === "alt" ? "설명(alt)" : required}이(가) 필요합니다`);
      }
    }
  }
}

/** What check:dist requires of a tag the author wrote out. */
function checkElement({ name, node, jsx, attributes }: Tag, base: string, add: Add) {
  if (attributes.has("datamarkdown")) return;
  if (name === "h1") {
    add("error", node, "h1", "<h1>은 글 제목에만 씁니다. 절 제목은 \"## \"로 쓰세요");
  }
  if (name !== "img") return;
  if (!jsx && !attributes.has("alt")) add("error", node, "image-alt", "<img>에 설명(alt)이 없습니다");
  const sized = ["width", "height"].every((key) => attributes.has(key) && /^\d+$/.test(attributes.get(key) ?? "0"));
  if (attributes.get("src")?.startsWith(`${base}images/`) && !sized) {
    add("publish", node, "image-size", "<img>에 width와 height를 숫자로 모두 적어 주세요(없으면 그림이 뜰 때 화면이 밀립니다). ![설명](주소)로 쓰면 크기가 자동으로 들어갑니다");
  }
}

/** Tags that have no end, or whose end HTML lets out. */
const OPEN_TAGS = new Set(
  "area base br col embed hr img input link meta source track wbr p li dt dd tr td th thead tbody tfoot colgroup option".split(" "),
);

/**
 * `vector<double>` and `<your-name>` in .md: a word in angle brackets is a
 * tag to Markdown, so it vanishes from the sentence. A tag that was meant
 * is closed somewhere. (.mdx reports these as syntax errors.)
 */
function checkUnclosedTags(html: string, node: Node, body: string, add: Add) {
  for (const { 0: tag, 1: name = "", index } of html.matchAll(/<([a-z][\w:-]*)(?:"[^"]*"|'[^']*'|[^>"'])*>/gi)) {
    const known = name.toLowerCase();
    if (tag.endsWith("/>") || OPEN_TAGS.has(known) || ACTIVE_ELEMENTS.has(known) || RAW_TEXT_ELEMENTS.has(known)) continue;
    if (/^(?:Callout|Figure)$/.test(name) || new RegExp(`</${name}\\s*>`, "i").test(body)) continue;
    const line = (node.position?.start.line ?? 1) + html.slice(0, index).split("\n").length - 1;
    add("warning", line, "html-tag", `<${name}>는 태그로 읽혀 글에서 사라집니다. 글자라면 백틱으로 감싸거나 \\<로 쓰고, 태그라면 </${name}>로 닫으세요`);
  }
}

function tagUrls({ attributes }: Tag): string[] {
  const srcset = (attributes.get("srcset") ?? "").split(",").map((part) => part.trim().split(/\s+/)[0]);
  return [attributes.get("href"), attributes.get("src"), ...srcset].filter((url): url is string => Boolean(url));
}

function decodable(url: string): boolean {
  try {
    decodeURI(url);
    return true;
  } catch {
    return false;
  }
}

function checkTex(node: Node, display: boolean, add: Add, anchors: Anchors) {
  const tex = node.value ?? "";
  try {
    katex.renderToString(tex, { displayMode: display, throwOnError: true, strict: "ignore" });
  } catch (error) {
    const reason = (error instanceof Error ? error.message : String(error)).replace(/^KaTeX parse error: /, "").replace(/\s+/g, " ");
    const hint =
      node.type === "math" && /(?<!\\)\$\$/.test(tex)
        ? ". 닫는 $$는 다른 글자 없이 한 줄에 혼자 써야 합니다"
        : node.type === "inlineMath" && /\\tag\b/.test(tex)
          ? ". 번호(\\tag)는 따로 떼어 쓴 식에만 붙습니다. 식의 앞줄과 뒷줄에 $$만 따로 쓰세요"
          : "";
    add("error", node, "tex", `KaTeX가 이 수식을 그리지 못합니다: ${reason}${hint}`);
  }
  if (display) anchors.equation(tex, node);
}

/**
 * GFM splits a row at every bare "|" before math or code is parsed, so
 * `$|x|$` breaks up and cells beyond the header's last one are dropped.
 */
function checkTable(table: Node, body: string, add: Add) {
  const rows = table.children ?? [];
  const columns = rows[0]?.children?.length ?? 0;
  for (const row of rows) {
    const split = splitMath(body.slice(row.position?.start.offset ?? 0, row.position?.end.offset ?? 0));
    if (split) {
      add("error", row, "table-math", `표 안의 수식 ${split}에 있는 |에서 칸이 나뉘어 내용이 사라집니다. ${BAR_ADVICE}`);
    } else if (row.children?.slice(columns).some((cell) => cell.children?.length)) {
      add("publish", row, "table-cells", `표의 제목 줄은 ${columns}칸인데 이 줄은 ${row.children.length}칸이라 넘치는 칸이 사라집니다. 칸 수를 맞추고, 글자로 쓴 |는 코드 안에서도 \\|로 쓰세요`);
    }
  }
}

/**
 * remark-math pairs any two "$" in a block, so "$2에서 $3" draws "2에서 "
 * as a formula, and "$5이고 크기는 $n$" everything up to the "n".
 */
function checkDollars(block: Node, body: string, add: Add) {
  const formulas: Node[] = [];
  let loose = false;
  visit(block as never, (node: Node) => {
    const start = node.position?.start.offset ?? 0;
    const end = node.position?.end.offset ?? 0;
    if (node.type === "link" && body[start] !== "[") return SKIP; // a bare URL
    if (node.type === "inlineMath" && !body.startsWith("$$", start)) formulas.push(node);
    if (node.type === "text" && /(?<!\\)\$/.test(body.slice(start, end))) loose = true;
    return undefined;
  });
  const price = formulas.find((node) => {
    const end = node.position?.end.offset ?? 0;
    const tex = body.slice((node.position?.start.offset ?? 0) + 1, end - 1);
    return (
      /^\s|\s$|\n/.test(tex) ||
      (/\d/.test(body[end] ?? "") && !/\\[a-zA-Z]/.test(tex)) ||
      (loose && hasProse(tex))
    );
  });
  if (price) {
    add("error", price, "stray-dollar", '한 문단에 "$"가 두 개 이상이면 그 사이가 수식으로 읽혀 사라집니다. 달러 기호는 \\$로 쓰고, 인라인 수식은 $x$처럼 한 줄에 쓰세요');
  }
}

/** Korean outside \text{…}: more likely a sentence than a formula. */
function hasProse(tex: string): boolean {
  return HANGUL.test(tex.replace(/\\text\w*\{[^}]*\}/g, ""));
}

const BAR_ADVICE = "절댓값은 \\lvert x \\rvert, 조건부 확률은 \\mid로 쓰세요";

/** The first formula in a table row that a bare "|" cuts in two. */
function splitMath(source: string): string | undefined {
  const text = source.replace(/(`+)(?:(?!\1)[^\n])*?\1/g, (code) => " ".repeat(code.length));
  // "비용($) | 절감($)", "US$ | A$" and "$5 | 3$" are currency, not a formula.
  const math = text.match(/(?<![\\$\w])\$(?![\s)\]*])[^$\n]+?(?<![\s(])\$(?!\d)/g) ?? [];
  return math.find((tex) => /(?<!\\)\|/.test(tex) && !/^\$[\d.,]+\s*\|/.test(tex) && !hasProse(tex));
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
  if (/^[ \t]*\|?[ \t]*:?-{2,}:?[ \t]*(?:\|[ \t]*:?-{2,}:?[ \t]*)+\|?[ \t]*$/m.test(source)) {
    add("publish", node, "table-cells", `제목 줄과 |---| 줄의 칸 수가 달라 표가 아니라 글자로 나옵니다. 칸 수를 맞추고, 제목 줄의 수식에 |가 있으면 ${BAR_ADVICE}`);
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

/** What gives a number its address, for a link to one the post doesn't have. */
const NUMBERED: Record<string, string> = {
  eq: "\\tag{…}로 번호를 붙인 식이 있어야 합니다",
  fig: '캡션이 "그림 N"으로 시작하는 <Figure>가 있어야 합니다',
  tbl: '표 바로 윗줄에 "표 N. 설명" 문단이 있어야 합니다',
};

/**
 * Ids in the post: each one once, and every in-post `#…` link lands on
 * one of them (check:dist would otherwise fail the deploy).
 */
class Anchors {
  readonly ids = new Set<string>();
  private readonly links: { id: string; node: Node }[] = [];
  /** A tag whose TeX isn't plain text gets an id we can't predict here. */
  opaqueTag = false;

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

  link(id: string, node: Node) {
    this.links.push({ id, node });
  }

  finish() {
    for (const { id: fragment, node } of this.links) {
      const id = decoded(fragment);
      if (hasFragment(this.ids, fragment) || (id.startsWith("eq-") && this.opaqueTag)) continue;
      const missing = NUMBERED[/^(?:eq|fig|tbl)(?=-)/.exec(id)?.[0] ?? ""];
      this.add("publish", node, "anchor", `#${id}로 가는 링크가 있지만 ${missing ? `이 글에 그 번호가 없습니다. ${missing}` : `이 글에 그런 절이 없습니다. ${this.hint(id)}`}`);
    }
  }

  private hint(id: string): string {
    if (id === "top") return "글 맨 위로 가는 링크는 #main-content로 쓰세요";
    const slug = new Slugger().slug(id);
    const near = [...this.ids].find((known) => known && (known === slug || (slug && known.startsWith(slug)) || slug.startsWith(`${known}-`)));
    return near
      ? `#${near}로 고치세요`
      : '절 제목을 소문자로, 공백은 -로 바꾸고 문장부호를 뺀 것이 주소입니다("## 결과 비교"는 #결과-비교)';
  }

  claim(id: string, node: Node, what: string) {
    if (PAGE_IDS.has(id)) {
      this.add("publish", node, "anchor", `${what} #${id}가 글 페이지의 다른 부분(댓글, 메뉴 등)과 겹칩니다. 다른 이름으로 바꿔 주세요`);
    } else if (this.ids.has(id)) {
      this.add("publish", node, "anchor", `${what} #${id}가 두 번 쓰였습니다. 링크가 한쪽으로만 가니 하나로 정리하세요`);
    }
    this.ids.add(id);
  }
}
