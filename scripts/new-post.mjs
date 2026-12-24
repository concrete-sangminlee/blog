#!/usr/bin/env node
/**
 * Scaffold a draft post: npm run new-post -- "글 제목" [--slug=beam-deflection]
 * Shares slug, date and frontmatter rules with the admin and the audit.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { serializePost } from "../src/lib/frontmatter.ts";
import { POST_LIMITS, slugAdvice, slugify, toOffsetIsoString } from "../src/lib/post-rules.ts";

const ROOT = path.join(import.meta.dirname, "..");
const CONTENT_DIR = path.resolve(ROOT, process.env.BLOG_CONTENT_DIR ?? "src/content/blog");

function fail(message) {
  console.error(message);
  process.exit(1);
}

const args = process.argv.slice(2);
// Without the `--` separator npm takes --slug for itself and passes it on
// only as this variable.
const slugArg = args.find((arg) => arg.startsWith("--slug="))?.slice("--slug=".length) ?? process.env.npm_config_slug;
const title = args.filter((arg) => !arg.startsWith("--slug=")).join(" ").trim();
// npm turns "--slug 주소", without the =, into "true" and a stray title word.
if (!title || args.includes("--slug") || slugArg === "true") fail('사용법: npm run new-post -- "글 제목" [--slug=영문-주소]');
if (title.length < POST_LIMITS.title.min) fail(`제목은 ${POST_LIMITS.title.min}자 이상이어야 합니다`);
if (title.length > POST_LIMITS.title.max) fail(`제목은 ${POST_LIMITS.title.max}자 이하로 줄여주세요`);

const slug = slugArg !== undefined ? slugArg : slugify(title);
if (!slug) fail("슬러그로 변환할 글자(한글, 영문, 숫자)가 없습니다");
if (slug !== slugify(slug)) fail(`주소에는 소문자, 숫자, 한글, 하이픈만 쓸 수 있습니다 (예: ${slugify(slug)})`);

const filepath = path.join(CONTENT_DIR, `${slug}.mdx`);
for (const ext of [".mdx", ".md"]) {
  const existing = path.join(CONTENT_DIR, `${slug}${ext}`);
  if (existsSync(existing)) fail(`같은 주소의 글이 이미 있습니다: ${path.relative(process.cwd(), existing)}`);
}

mkdirSync(CONTENT_DIR, { recursive: true });
writeFileSync(
  filepath,
  serializePost(
    {
      title,
      // Long enough for the schema's minimum so `npm run dev` works right
      // away; replace it before publishing.
      description: "여기에 한 줄 설명을 적어주세요.",
      pubDate: toOffsetIsoString(),
      tags: [],
      draft: true,
      verified: false,
      featured: false,
      math: false,
    },
    "여기에 글을 작성하세요.",
  ),
  "utf8",
);

console.log(`생성됨: ${path.relative(process.cwd(), filepath)}`);
const advice = slugAdvice(slug);
if (advice) console.warn(`참고: ${advice} 파일 이름을 바꾸면 주소도 바뀝니다(발행 전). 다음부터는 --slug=영문-주소로 처음부터 정할 수 있습니다.`);
console.log("발행하려면 사실 확인 후 verified: true 와 draft: false 를 함께 설정하세요.");
