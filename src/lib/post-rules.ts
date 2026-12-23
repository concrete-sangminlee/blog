/**
 * Editorial rules for posts: the single source of truth for limits,
 * slugs, publish dates and the prose audit.
 *
 * Imported by the content schema (build-time validation), the audit
 * script (CI), `new-post` (scaffolding), the browser admin (pre-save
 * checks) and the unit tests, so every entry point enforces the same
 * thing. Framework-free and Node-type-strip friendly; see frontmatter.ts.
 */
import { slug as githubSlug } from "github-slugger";
import { FrontmatterError, parsePost, type FrontmatterData } from "./frontmatter.ts";

export const POST_LIMITS = {
  title: { min: 6, max: 100 },
  description: { min: 16, max: 200 },
  tags: { max: 5 },
  /** Minimum body length (raw characters, trimmed) for a published post. */
  publishedBodyMin: 900,
  /** Minimum number of `##` sections for a published post. */
  publishedSectionsMin: 3,
} as const;

export const REQUIRED_KEYS = [
  "title",
  "description",
  "pubDate",
  "tags",
  "draft",
  "verified",
  "featured",
] as const;

/**
 * Phrases that assert a universal claim. Soft Korean hedges such as
 * "보통"/"대부분" already signal personal observation, so they are not here.
 */
export const BROAD_PHRASES = [
  "반드시",
  "항상",
  "일반적으로",
  "일반적인 원칙",
  "일반적인 것",
  "누구나",
  "다들",
  "90%",
  "100%",
] as const;

/**
 * Turn a title into a URL slug. Keeps Hangul, ASCII letters and digits,
 * collapses whitespace/underscores into single hyphens.
 *
 *   slugify("Hello, World!")      -> "hello-world"
 *   slugify("구조 해석 101")        -> "구조-해석-101"
 *   slugify("'유레카' 순간의 진실")  -> "유레카-순간의-진실"
 */
export function slugify(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .trim()
    .replace(/[^\p{Script=Hangul}a-z0-9\s_-]/gu, "")
    .replace(/[\s_]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Format a Date as local ISO-8601 *with* its UTC offset, e.g.
 * `2026-11-04T13:05:00+09:00`. Writing the offset keeps the instant
 * unambiguous: an offset-less timestamp is read as UTC by YAML, which
 * would shift a Korean evening post to the next morning.
 */
export function toOffsetIsoString(date: Date = new Date()): string {
  const pad = (n: number) => String(Math.trunc(Math.abs(n))).padStart(2, "0");
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}` +
    `${sign}${pad(offsetMinutes / 60)}:${pad(offsetMinutes % 60)}`
  );
}

/**
 * The id (URL slug) Astro's glob loader gives a post: a `slug` frontmatter
 * key wins, else each path segment of the file name through github-slugger,
 * exactly as astro/dist/content/utils.js getContentEntryIdAndSlug does.
 *
 *   postIdFromPath("My Post.md")        -> "my-post"
 *   postIdFromPath("2026/note.mdx")     -> "2026/note"
 */
export function postIdFromPath(relativePath: string, frontmatterSlug?: unknown): string {
  if (typeof frontmatterSlug === "string" && frontmatterSlug) return frontmatterSlug;
  return relativePath
    .replace(/\\/g, "/")
    .replace(/\.[^./]+$/, "")
    .split("/")
    .map((segment) => githubSlug(segment))
    .join("/")
    .replace(/\/index$/, "");
}

/** Longest shared URL path segment (percent-encoded) before we suggest a shorter slug. */
export const SLUG_ADVICE_BYTES = 80;

/**
 * Advice for a slug that makes an unwieldy address: every Hangul syllable
 * is 9 characters once a browser or chat app percent-encodes it, so a
 * 20-character Korean slug becomes a ~180-character link. A warning, not
 * an error: Korean slugs work, they just share badly.
 */
export function slugAdvice(slug: string): string | null {
  const encoded = encodeURI(slug).length;
  if (encoded <= SLUG_ADVICE_BYTES) return null;
  return `주소가 길어 공유할 때 ${encoded}자로 늘어납니다(한글은 한 글자가 9자로 인코딩됨). 짧은 영문 주소(예: beam-deflection)를 권합니다.`;
}

/** Top-level paths the site already uses; a post with one of these ids is never built. */
export const RESERVED_POST_IDS = ["about", "posts", "admin", "og", "images", "404"] as const;

/**
 * Why a post id can't be published, or null when it is fine. Posts are
 * served by the single-segment route src/pages/[slug].astro.
 */
export function postIdProblem(id: string): string | null {
  if (!id) return "파일 이름에 주소로 쓸 수 있는 글자가 없습니다";
  if (id.includes("/")) {
    return `글은 하위 폴더에 둘 수 없습니다(/${id}/가 됨). 파일을 blog 폴더 바로 아래로 옮겨 주세요`;
  }
  if ((RESERVED_POST_IDS as readonly string[]).includes(id)) {
    return `/${id}/ 주소는 사이트가 이미 쓰고 있습니다. 다른 파일 이름이나 slug를 정해 주세요`;
  }
  return null;
}

const HAS_OFFSET_RE = /(?:Z|[+-]\d{2}:?\d{2})$/;

export type Severity = "error" | "warning";

export interface Finding {
  severity: Severity;
  /** 1-based line in the source file; 0 when the finding is file-level. */
  line: number;
  rule: string;
  message: string;
}

/**
 * Replace fenced code blocks (``` and ~~~), inline code and comments with
 * blanks of equal shape, so prose rules never fire on code while line numbers stay
 * exact. A `# comment` inside a bash block is not an <h1>.
 */
export function maskCode(body: string): { prose: string; unclosedFenceLine: number | null } {
  const lines = body.split("\n");
  let fence: { marker: string; line: number } | null = null;
  let commentEnd: string | null = null;
  // Fences may sit inside blockquotes ("> ```") and list items (indented,
  // or on the marker's own line: "1. ```bash").
  // A backtick fence's info string can't contain a backtick (CommonMark),
  // so "```pip install```" at the start of a line is inline code.
  const FENCE_OPEN = /^(?:[ \t]*(?:>|(?:[-*+]|\d+[.)])[ \t]))*[ \t]*(`{3,}(?![^`\n]*`)|~{3,})/;
  const FENCE_CLOSE = /^(?:[ \t]*>)*[ \t]*(`{3,}|~{3,})\s*$/;
  const LIST_ITEM = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]/;
  const COMMENT_OPEN = /(?<!\\)(?:<!--|\{\/\*)/;
  let inList = false;
  let previousBlank = true;
  let inIndentedCode = false;
  const out = lines.map((source, index) => {
    let line = source;
    if (commentEnd) {
      const end = line.indexOf(commentEnd);
      if (end < 0) return "";
      line = " ".repeat(end + commentEnd.length) + line.slice(end + commentEnd.length);
      commentEnd = null;
    }
    if (fence) {
      const close = line.match(FENCE_CLOSE);
      if (close?.[1] && close[1][0] === fence.marker[0] && close[1].length >= fence.marker.length) {
        fence = null;
      }
      return "";
    }
    const open = line.match(FENCE_OPEN);
    if (open?.[1]) {
      fence = { marker: open[1], line: index };
      if (LIST_ITEM.test(line)) inList = true;
      return "";
    }

    const blank = line.trim() === "";
    if (LIST_ITEM.test(line)) inList = true;
    else if (!blank && !/^[ \t]/.test(line)) inList = false;
    // CommonMark indented code: 4+ spaces (or a tab) after a blank line,
    // outside a list (where indentation means continuation instead).
    const indented = /^(?: {4}|\t)/.test(line);
    inIndentedCode = !inList && indented && (previousBlank || inIndentedCode);
    previousBlank = blank;
    if (inIndentedCode) return "";
    if (blank) inIndentedCode = false;

    let text = line.replace(/(`+)(?:(?!\1)[\s\S])*?\1/g, (m) => " ".repeat(m.length));
    // <!-- … --> (.md) and {/* … */} (.mdx), on one line or several.
    for (let start = text.search(COMMENT_OPEN); start >= 0; start = text.search(COMMENT_OPEN)) {
      const close = text[start] === "<" ? "-->" : "*/";
      const end = text.indexOf(close, start + 3);
      if (end >= 0) {
        text = text.slice(0, start) + " ".repeat(end + close.length - start) + text.slice(end + close.length);
        continue;
      }
      // Never closed, or cut off by the end of its paragraph: plain text.
      // An HTML comment that starts its own line has no such limit.
      const ownLine = text.slice(0, start).trim() === "";
      const rest = lines.slice(index + 1);
      const closing = rest.findIndex((next) => next.includes(close));
      const blankLine = rest.findIndex((next) => next.trim() === "");
      if (ownLine ? closing < 0 && close === "*/" : closing < 0 || (blankLine >= 0 && blankLine < closing)) break;
      commentEnd = close;
      text = text.slice(0, start);
    }
    return text;
  });
  const unclosed = fence as { marker: string; line: number } | null;
  return { prose: out.join("\n"), unclosedFenceLine: unclosed ? unclosed.line : null };
}

/** Strip math so `$...$` / `$$...$$` don't count as prose or trip rules. */
function maskMath(prose: string): string {
  return prose
    .replace(/\$\$[\s\S]*?\$\$/g, (m) => m.replace(/[^\n]/g, " "))
    .replace(/(?<![\\$])\$(?!\s)[^$\n]+?(?<!\s)\$(?!\d)/g, (m) => " ".repeat(m.length));
}

/** True when the body uses `$...$` / `$$...$$` math outside of code. */
export function hasMathSyntax(body: string): boolean {
  const { prose } = maskCode(body);
  return /\$\$[\s\S]+?\$\$/.test(prose) || /(?<![\\$])\$(?!\s)[^$\n]+?(?<!\s)\$(?!\d)/.test(prose);
}

function asString(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

/**
 * Read a frontmatter date the way Astro's YAML parser does in CI: an
 * offset-less date or date-time is UTC. (`new Date("2026-11-25 08:30")`
 * would use the machine's zone, so the admin in KST and CI in UTC could
 * disagree about whether a post is in the future.)
 */
function parseDate(value: unknown): Date | null {
  if (value instanceof Date) return Number.isNaN(value.valueOf()) ? null : value;
  if (typeof value !== "string") return null;
  let text = value.trim();
  // YAML and Date roll February 30th over to March instead of rejecting it.
  const [, year, month, day] = /^(\d{4})-(\d{2})-(\d{2})/.exec(text) ?? [];
  if (day && Number(day) > new Date(Date.UTC(Number(year), Number(month), 0)).getUTCDate()) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) text += "T00:00:00Z";
  else if (/^\d{4}-\d{2}-\d{2}[T ]\d/.test(text)) {
    text = text.replace(" ", "T");
    if (!HAS_OFFSET_RE.test(text)) text += "Z";
  }
  const date = new Date(text);
  return Number.isNaN(date.valueOf()) ? null : date;
}

export interface AuditOptions {
  /** Defaults to `Date.now()`; injectable for deterministic tests. */
  now?: number;
  /** Site base path, used to catch root-relative links that skip it. */
  base?: string;
}

/**
 * Audit one post. Errors block CI and admin saves; warnings are advisory.
 * Rules that only matter for published writing are skipped for drafts.
 */
export function auditPost(source: string, options: AuditOptions = {}): Finding[] {
  const now = options.now ?? Date.now();
  const base = (options.base ?? "/blog").replace(/\/$/, "");
  const findings: Finding[] = [];
  const add = (severity: Severity, line: number, rule: string, message: string) =>
    findings.push({ severity, line, rule, message });

  let data: FrontmatterData;
  let body: string;
  let offset: number;
  try {
    const parsed = parsePost(source);
    data = parsed.data;
    body = parsed.body;
    offset = parsed.bodyStartLine - 1;
  } catch (error) {
    const message = error instanceof FrontmatterError ? error.message : String(error);
    add("error", 1, "frontmatter", message);
    return findings;
  }

  for (const key of REQUIRED_KEYS) {
    if (data[key] === undefined || data[key] === null || data[key] === "") {
      add("error", 1, "required-key", `frontmatter에 ${key}가 없습니다`);
    }
  }

  // Types the content schema enforces; without these a post passes the
  // audit (and the admin's pre-save check) and then fails the build.
  for (const key of ["draft", "verified", "featured", "math"]) {
    if (data[key] !== undefined && typeof data[key] !== "boolean") {
      add("error", 1, "type", `${key}는 true 또는 false여야 합니다(지금: ${JSON.stringify(data[key])})`);
    }
  }
  for (const key of ["title", "description"]) {
    if (data[key] !== undefined && data[key] !== null && typeof data[key] !== "string") {
      add("error", 1, "type", `${key}는 따옴표로 감싼 글자여야 합니다(지금: ${JSON.stringify(data[key])})`);
    }
  }
  const image = data["image"];
  if (image !== undefined) {
    const ok =
      image !== null &&
      typeof image === "object" &&
      !Array.isArray(image) &&
      typeof image["url"] === "string" &&
      image["url"].trim() !== "" &&
      typeof image["alt"] === "string" &&
      image["alt"].trim() !== "";
    if (!ok) add("error", 1, "image", "대표 이미지에는 url과 alt(이미지 설명)가 모두 있어야 합니다");
    else {
      const url = String((image as Record<string, unknown>)["url"]);
      if (url.startsWith("/") && !url.startsWith("//") && url !== base && !url.startsWith(`${base}/`)) {
        add("error", 1, "base-path", `대표 이미지 주소 ${url}에 사이트 경로 "${base}/"가 빠져 있어 이미지가 나오지 않습니다(${base}${url})`);
      } else if (!/^(?:\/|https?:\/\/)/.test(url)) {
        add(data["draft"] === true ? "warning" : "error", 1, "image", `대표 이미지 주소 ${url}로는 이미지를 찾을 수 없습니다. ${base}/images/…처럼 ${base}/부터, 다른 사이트의 이미지는 https://부터 쓰세요`);
      }
    }
  }

  const isDraft = data["draft"] === true;
  // Anything but draft: true is published as far as the gate is concerned.
  if (!isDraft && data["verified"] !== true) {
    add("error", 1, "verified", "발행하려면 사실 확인을 마치고 verified: true(사실 확인 완료)를 체크해야 합니다");
  }

  const title = asString(data["title"])?.trim() ?? "";
  const description = asString(data["description"])?.trim() ?? "";
  if (title && title.length < POST_LIMITS.title.min) {
    add("error", 1, "title-length", `제목이 너무 짧습니다(${POST_LIMITS.title.min}자 이상)`);
  }
  if (title.length > POST_LIMITS.title.max) {
    add("error", 1, "title-length", `제목이 너무 깁니다(${POST_LIMITS.title.max}자 이하)`);
  }
  if (description && description.length < POST_LIMITS.description.min) {
    add("error", 1, "description-length", `설명이 너무 짧습니다(${POST_LIMITS.description.min}자 이상)`);
  }
  if (description.length > POST_LIMITS.description.max) {
    add("error", 1, "description-length", `설명이 너무 깁니다(${POST_LIMITS.description.max}자 이하)`);
  }
  if (description.length > 160) {
    add("warning", 1, "description-length", "설명이 160자를 넘으면 대부분의 검색 결과에서 잘립니다");
  }

  const tags = data["tags"];
  if (tags !== undefined && !Array.isArray(tags)) {
    add("error", 1, "tags", "tags는 목록이어야 합니다(예: [\"구조공학\", \"수치해석\"])");
  } else if (Array.isArray(tags)) {
    if (tags.length > POST_LIMITS.tags.max) {
      add("error", 1, "tags", `태그는 ${POST_LIMITS.tags.max}개까지 쓸 수 있습니다`);
    }
    // YAML reads `tags: [2026]` as a number, which the schema rejects.
    if (tags.some((tag) => typeof tag !== "string")) {
      add("error", 1, "tags", '태그는 모두 글자여야 합니다. 숫자나 날짜는 따옴표로 감싸 주세요(tags: ["2026"])');
    }
    const lowered = tags.map((tag) => String(tag).trim().toLowerCase());
    if (lowered.some((tag) => tag === "")) add("error", 1, "tags", "빈 태그가 있습니다");
    if (new Set(lowered).size !== lowered.length) add("error", 1, "tags", "같은 태그가 두 번 있습니다");
  }

  // Astro uses a frontmatter slug verbatim as the URL path.
  const slug = data["slug"];
  if (slug !== undefined) {
    if (typeof slug !== "string" || slug === "") {
      add("error", 1, "slug", "slug가 비어 있습니다");
    } else if (githubSlug(slug) !== slug) {
      add("error", 1, "slug", `slug "${slug}"는 주소에 쓸 수 없습니다. 소문자, 숫자, 한글, 하이픈만 쓰세요(예: "${githubSlug(slug)}")`);
    }
  }

  const pub = parseDate(data["pubDate"]);
  if (data["pubDate"] !== undefined && !pub) {
    add("error", 1, "pub-date", `발행 시각 ${String(data["pubDate"])}을(를) 날짜로 읽을 수 없습니다`);
  }
  if (pub && pub.valueOf() > now) {
    add("error", 1, "pub-date", `발행 시각 ${String(data["pubDate"])}이(가) 미래입니다. 정적 사이트라 예약 발행은 되지 않습니다`);
  }
  if (typeof data["pubDate"] === "string" && /\d[T ]\d/.test(data["pubDate"]) && !HAS_OFFSET_RE.test(data["pubDate"].trim())) {
    add("warning", 1, "pub-date", "발행 시각에 시간대(+09:00)가 없어 UTC로 읽힙니다. 저녁에 쓴 글이 다음 날로 표시될 수 있습니다");
  }
  const updated = parseDate(data["updatedDate"]);
  if (data["updatedDate"] !== undefined && !updated) {
    add("error", 1, "updated-date", "수정 시각(updatedDate)을 날짜로 읽을 수 없습니다");
  }
  if (pub && updated && updated < pub) {
    add("error", 1, "updated-date", "수정 시각이 발행 시각보다 이릅니다");
  }

  const { prose: noCode, unclosedFenceLine } = maskCode(body);
  if (unclosedFenceLine !== null) {
    add("error", unclosedFenceLine + 1 + offset, "code-fence", "코드 블록(```)이 닫히지 않았습니다. 이후 본문이 모두 코드로 보입니다");
  }
  const prose = maskMath(noCode);
  const proseLines = prose.split("\n");

  const headings: { depth: number; text: string; line: number }[] = [];
  proseLines.forEach((line, index) => {
    const match = line.match(/^ {0,3}(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (match?.[1] && match[2]) {
      headings.push({ depth: match[1].length, text: match[2], line: index + 1 + offset });
    }
  });

  for (const heading of headings) {
    if (heading.depth === 1) {
      add("error", heading.line, "h1", '본문에 "# " 제목이 있습니다. 글 제목이 이미 가장 큰 제목이니 절 제목은 "## "로 쓰세요');
    }
  }
  let previousDepth = 1;
  for (const heading of headings) {
    if (heading.depth > previousDepth + 1) {
      add("warning", heading.line, "heading-order", `제목 단계가 h${previousDepth}에서 h${heading.depth}로 건너뜁니다(목차와 화면 읽기 프로그램이 헷갈립니다)`);
    }
    previousDepth = heading.depth;
  }

  if (!isDraft) {
    const bodyLength = body.trim().length;
    if (bodyLength < POST_LIMITS.publishedBodyMin) {
      add("error", 0, "body-length", `발행하려면 본문이 ${POST_LIMITS.publishedBodyMin}자 이상이어야 합니다(지금 ${bodyLength}자)`);
    }
    const sections = headings.filter((h) => h.depth === 2);
    if (sections.length < POST_LIMITS.publishedSectionsMin) {
      add("error", 0, "sections", `발행하려면 "## " 절이 ${POST_LIMITS.publishedSectionsMin}개 이상 있어야 합니다(지금 ${sections.length}개)`);
    }
    const generic = sections.find((h) => h.text.trim() === "결론");
    if (generic) add("error", generic.line, "generic-heading", '"결론" 같은 막연한 절 제목 대신 내용을 담은 제목을 써 주세요');
  }

  proseLines.forEach((line, index) => {
    const lineNo = index + 1 + offset;
    if (line.includes("—")) add("error", lineNo, "em-dash", "em dash(—)가 있습니다. 쉼표, 괄호, 쌍점(:)으로 바꿔 주세요");
    for (const phrase of BROAD_PHRASES) {
      if (line.includes(phrase)) add("warning", lineNo, "broad-phrase", `"${phrase}" 같은 단정적인 표현에는 근거나 범위를 덧붙여 주세요`);
    }
    for (const match of line.matchAll(/!\[([^\]]*)\]\(\s*<?([^)\s>]+)/g)) {
      if (!match[1]?.trim()) add("error", lineNo, "image-alt", `이미지 ${match[2]}에 설명(alt)이 없습니다. [ ] 안에 무엇을 보여 주는지 적어 주세요`);
    }
    for (const match of line.matchAll(/\]\(\s*<?(\/[^)\s>]*)|\b(?:src|href)=["'](\/[^"']*)/g)) {
      const url = match[1] ?? match[2] ?? "";
      if (url.startsWith("//")) continue;
      if (url !== base && !url.startsWith(`${base}/`)) {
        add("error", lineNo, "base-path", `주소 ${url}에 사이트 경로 "${base}/"가 빠져 있어 404가 납니다(${base}${url})`);
      }
    }
  });

  // remark-math pairs ANY two "$" in a paragraph, so "$2에서 $3" renders
  // "2에서 " as math and the dollar signs vanish. Math this audit already
  // recognised was masked above; whatever "$" remain are prices or typos.
  // Each list item and each table cell is its own inline context; link
  // destinations and autolinks are never parsed as math.
  const dollarText = prose
    .split("\n")
    .map((line) =>
      line
        .replace(/\]\([^)]*\)/g, "]()")
        .replace(/<https?:[^>]*>/g, " ")
        .replace(/https?:\/\/\S+/g, " ")
        .replace(/^(?:[ \t]*>)+/, ""),
    );
  let paragraphStart = -1;
  let dollars = 0;
  const countDollars = (text: string) => (text.match(/(?<!\\)\$/g) ?? []).length;
  const report = (line: number) =>
    add(
      "error",
      line + 1 + offset,
      "stray-dollar",
      '한 문단에 "$"가 두 개 이상이면 그 사이가 수식으로 읽혀 사라집니다. 달러 기호는 \\$로 쓰고, 인라인 수식은 $x$처럼 한 줄에 쓰세요',
    );
  const flushParagraph = () => {
    if (dollars >= 2) report(paragraphStart);
    paragraphStart = -1;
    dollars = 0;
  };
  dollarText.forEach((line, index) => {
    if (line.trim() === "" || /^#{1,6}\s/.test(line)) {
      flushParagraph();
      return;
    }
    if (/^\s*\|/.test(line)) {
      flushParagraph();
      if (line.split("|").some((cell) => countDollars(cell) >= 2)) report(index);
      return;
    }
    if (/^[ \t]*(?:[-*+]|\d+[.)])[ \t]/.test(line)) flushParagraph();
    if (paragraphStart < 0) paragraphStart = index;
    dollars += countDollars(line);
  });
  flushParagraph();

  if (data["math"] !== true && hasMathSyntax(body)) {
    add("warning", 0, "math", "본문에 $…$ 수식이 있는데 math: true가 아닙니다(수식 스타일은 자동으로 불러오지만, 표시해 두면 의도가 분명해집니다)");
  }

  return findings.sort((a, b) => a.line - b.line);
}

export function hasErrors(findings: readonly Finding[]): boolean {
  return findings.some((finding) => finding.severity === "error");
}
