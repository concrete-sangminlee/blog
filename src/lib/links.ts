import { SITE } from "../data/site.config.ts";
import { maskCode, type Finding } from "./post-rules.ts";

/**
 * Every external http(s) URL a post body links to or embeds: Markdown links
 * and images, reference definitions, <autolinks>, bare URLs, and href/src
 * attributes in MDX. Code blocks and inline code are ignored. Each URL is
 * returned once, with the 1-based line it first appears on.
 */
export function extractExternalLinks(body: string, lineOffset = 0): { url: string; line: number }[] {
  const { prose } = maskCode(body);
  const seen = new Map<string, number>();
  const patterns = [
    // Balanced parentheses are part of a URL (Beam_(structure)), as in
    // CommonMark link destinations and GFM autolinks.
    /\]\(\s*<?(https?:\/\/(?:[^\s()<>]|\([^\s()<>]*\))+)/g, // [text](url) and ![alt](url)
    /^\s*\[[^\]]+\]:\s*<?(https?:\/\/\S+?)>?(?:\s|$)/gm, // [ref]: url
    /<(https?:\/\/[^>\s]+)>/g, // <https://…>
    /\b(?:href|src)=["'](https?:\/\/[^"']+)["']/g, // MDX/HTML attributes
    /(?<!\]\()(?<!["'<\[=])\b(https?:\/\/(?:[^\s<>()"'`\]]|\([^\s<>()"'`\]]*\))+)/g, // bare URLs (GFM autolink)
  ];
  prose.split("\n").forEach((text, index) => {
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        const url = (match[1] ?? "").replace(/[.,;:!?]+$/, "");
        if (url && !seen.has(url)) seen.set(url, index + 1 + lineOffset);
      }
    }
  });
  return [...seen].map(([url, line]) => ({ url, line }));
}

/** Ids the page around a post uses (layouts and components, checked by links.test.ts). */
export const PAGE_IDS: ReadonlySet<string> = new Set([
  "cite-bibtex",
  "cite-heading",
  "cite-plain",
  "comments",
  "comments-status",
  "copy-toast",
  "disqus_thread",
  "image-zoom",
  "main-content",
  "menu-icon-close",
  "menu-icon-open",
  "mobile-menu-btn",
  "mobile-nav",
  "post-article-title",
  "post-comments-heading",
  "related-heading",
  "scroll-progress",
  "site-header",
  "to-top",
]);

/** A link from a post to another page or file of this site. */
export interface SiteLink {
  /** Decoded path after the base: "beam/", "images/a.png", "" for the home page. */
  path: string;
  /** Fragment as written, without the "#". */
  hash: string;
  line: number;
  /** An image without a size of its own: the build reads it from the file. */
  measured?: boolean;
}

export type ResolvedUrl =
  | { kind: "external" }
  | { kind: "section"; id: string }
  | { kind: "page"; path: string; hash: string }
  | { kind: "problem"; rule: "base-path" | "relative-url" | "trailing-slash" | "url"; message: string };

/** Where a post's href or src leads, by the rules scripts/check-dist.mjs applies to the built page. */
export function resolveSiteUrl(value: string, base: string): ResolvedUrl {
  const text = value.trim();
  if (!text || text === "#" || /^(?:mailto|tel|data|javascript|vbscript|blob):/i.test(text)) return { kind: "external" };
  if (text.startsWith("#")) return { kind: "section", id: text.slice(1) };
  // Posts sit one level below the base; "@" can't be a post's address.
  const self = `${base}@/`;
  let url: URL;
  let path: string;
  try {
    url = new URL(text, `${SITE.origin}${self}`);
    if (url.origin !== SITE.origin) return { kind: "external" };
    path = decodeURIComponent(url.pathname);
  } catch {
    return { kind: "problem", rule: "url", message: `주소 ${text}를 읽을 수 없습니다. 오타가 없는지, %가 잘못 들어가지 않았는지 확인하세요` };
  }
  // The owner's homepage shares the origin.
  if (path === "/" && !url.search && !url.hash) return { kind: "external" };
  let shown = text;
  try {
    shown = decodeURI(text);
  } catch {
    /* keep it as written */
  }
  if (path.startsWith(self)) {
    if (path === self && text.startsWith("?")) return { kind: "external" };
    return {
      kind: "problem",
      rule: "relative-url",
      message: `주소 ${shown}는 글 주소 아래에서 찾게 되어 깨집니다. 다른 사이트는 https://부터, 이 블로그의 글과 이미지는 ${base}부터 쓰세요`,
    };
  }
  if (`${path}/` !== base && !path.startsWith(base)) {
    return {
      kind: "problem",
      rule: "base-path",
      message: text.startsWith("/")
        ? `주소 ${shown}에 사이트 경로 "${base}"가 빠져 있어 404가 납니다(${base}${path.slice(1)})`
        : `주소 ${shown}는 이 블로그(${base}) 밖이라 배포 검사를 통과하지 못합니다. ${base} 아래 주소로 고치거나 링크를 빼 주세요`,
    };
  }
  if (!path.endsWith("/") && !/\.[^/]+$/.test(path)) {
    return { kind: "problem", rule: "trailing-slash", message: `주소 ${shown}의 끝에 /를 붙이세요(${path}/)` };
  }
  return { kind: "page", path: path.slice(base.length), hash: url.hash.slice(1) };
}

export interface SiteContents {
  /** Published posts by id, with the ids in each body when known (null skips the #section check). */
  posts: ReadonlyMap<string, ReadonlySet<string> | null>;
  /** Whether public/ has a file, by its path after the base. Omit to skip files. */
  hasFile?: (path: string) => boolean;
  /** Reported as warnings when the linking post is a draft. */
  draft?: boolean;
}

/** Links to posts, #sections of other posts and files that the site doesn't have. */
export function checkSiteLinks(links: readonly SiteLink[], site: SiteContents): Finding[] {
  const findings: Finding[] = [];
  const add = (line: number, message: string) =>
    findings.push({ severity: site.draft ? "warning" : "error", line, rule: "broken-link", message });
  for (const { path, hash, line } of links) {
    if (["", "about/", "posts/", "admin/"].includes(path)) continue;
    if (!path.endsWith("/")) {
      const card = /^og\/(.+)\.(?:png|webp)$/.exec(path)?.[1];
      const generated = /^(?:404\.html|index\.html|version\.json|sitemap-(?:index|0)\.xml|og\/index\.png)$/.test(path) || (card && site.posts.has(card));
      if (!generated && site.hasFile && !site.hasFile(path)) {
        add(line, `${SITE.base}/${path} 파일이 없습니다. public/${path}에 파일을 넣거나 주소를 고치세요`);
      }
      continue;
    }
    const id = path.slice(0, -1);
    const ids = site.posts.get(id);
    if (ids === undefined) {
      add(line, `${SITE.base}/${path}로 가는 링크가 있지만 발행된 글 중에 그 주소가 없습니다. 주소를 확인하거나, 초안이라면 그 글을 먼저 발행하세요`);
    } else if (hash && ids && !hasFragment(ids, hash)) {
      add(line, `${SITE.base}/${path} 글에 #${decoded(hash)} 절이 없습니다. 그 글의 절 제목을 확인하세요`);
    }
  }
  return findings;
}

/** Browsers try a fragment as written, then percent-decoded. */
export function hasFragment(ids: ReadonlySet<string>, fragment: string): boolean {
  return ids.has(fragment) || ids.has(decoded(fragment)) || PAGE_IDS.has(decoded(fragment));
}

export function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
