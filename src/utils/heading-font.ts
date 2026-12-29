import { createHash } from "node:crypto";
import { render } from "astro:content";
import subsetFont from "subset-font";
import { AUTHOR, HOME } from "@/data/site.config";
import { HEADING_FONT, headingLetters, unicodeRange } from "@/lib/heading-glyphs";
import { loadFont } from "@/utils/og-fonts";
import { href } from "@/utils/paths";
import { getAllPosts } from "@/utils/posts";

/**
 * Every h1 to h4 that isn't in a post. A new heading on a page or in a
 * component goes here too: check:dist fails when one is missing, because
 * its words would mix two typefaces.
 */
const FIXED = [
  HOME.title,
  AUTHOR.alternateName,
  "전체 글",
  "추천 글",
  "최근 글",
  "페이지를 찾을 수 없습니다",
  "관련 글",
  "이 글 인용하기",
  "댓글",
  "각주",
  "년", // the archive's "2026년"
];

/** Headings written as HTML in a post, which Astro doesn't collect. */
const HTML_HEADINGS = /<h([1-4])[\s>][\s\S]*?<\/h\1>/gi;

async function build() {
  const texts = [...FIXED];
  for (const post of await getAllPosts()) {
    const { headings } = await render(post);
    texts.push(post.data.title, ...headings.map(({ text }) => text), ...(post.body?.match(HTML_HEADINGS) ?? []));
  }
  const chars = headingLetters(texts.join(""));
  const data = await subsetFont(await loadFont("serif"), chars.join(""), {
    targetFormat: "woff2",
    // Copyright and licence, which the SIL OFL asks every copy to carry.
    preserveNameIds: [0, 13, 14],
  });
  const version = createHash("sha256").update(data).digest("hex").slice(0, 8);
  const url = `${href("/fonts/heading.woff2")}?v=${version}`;
  return {
    data,
    url,
    css: `@font-face{font-family:"${HEADING_FONT}";src:url("${url}") format("woff2");font-weight:600 700;font-display:swap;unicode-range:${unicodeRange(chars)}}`,
  };
}

let cached: ReturnType<typeof build> | null = null;

/**
 * What Newsreader can't draw in the site's headings: Noto Serif KR (14 MB)
 * cut down to the characters in use, about 20 KB for a handful of posts.
 * Dev builds it again on each page, so edits show.
 */
export function headingFont(): ReturnType<typeof build> {
  if (cached) return cached;
  const font = build();
  if (import.meta.env.PROD) cached = font;
  return font;
}
