#!/usr/bin/env node
/**
 * Editorial audit for every post. Uses the exact rules the admin and the
 * content schema use (src/lib/post-rules.ts, run via Node's type
 * stripping), so a post that passes here can't fail elsewhere.
 *
 *   npm run audit:blog                       # errors only
 *   npm run audit:blog -- --show-warnings    # errors + warnings
 *   npm run audit:blog -- --dir=tests/fixtures/blog
 */
import { statSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { auditPost, postIdFromPath, postIdProblem } from "../src/lib/post-rules.ts";
import { parsePost } from "../src/lib/frontmatter.ts";
import { inspectContent } from "../src/lib/content-check.ts";
import { checkSiteLinks, resolveSiteUrl } from "../src/lib/links.ts";
import { localImageSize } from "../src/utils/local-image-size.ts";
import { SITE } from "../src/data/site.config.ts";

// `--flag` and `--flag=value`; `--show-warnings=true` keeps working too.
const args = new Map(
  process.argv.slice(2).map((arg) => {
    const [key = "", value = "true"] = arg.replace(/^--/, "").split("=");
    return [key, value];
  }),
);
const showWarnings = args.get("show-warnings") === "true";

const ROOT = path.join(import.meta.dirname, "..");
const BLOG_DIR = path.resolve(ROOT, args.get("dir") ?? process.env.BLOG_CONTENT_DIR ?? "src/content/blog");

async function listPosts(dir) {
  try {
    const entries = await readdir(dir, { recursive: true, withFileTypes: true });
    return entries
      .filter((entry) => entry.isFile() && /\.mdx?$/.test(entry.name) && !entry.name.startsWith("_"))
      .map((entry) => path.join(entry.parentPath, entry.name))
      .sort();
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
}

const BASE = `${SITE.base}/`;

function hasPublicFile(file) {
  return statSync(path.join(ROOT, "public", file), { throwIfNoEntry: false })?.isFile() ?? false;
}

const files = await listPosts(BLOG_DIR);
const errors = [];
const warnings = [];
const seen = new Map();

function report(rel, findings) {
  for (const finding of findings) {
    const where = finding.line > 0 ? `${rel}:${finding.line}` : rel;
    (finding.severity === "error" ? errors : warnings).push(`${where}: ${finding.message} [${finding.rule}]`);
  }
}

// Links between posts can only be checked once every post has been read.
const published = new Map();
const linking = [];

for (const file of files) {
  const rel = path.relative(ROOT, file);
  const source = await readFile(file, "utf8");
  const findings = auditPost(source);
  let post = null;
  try {
    post = parsePost(source);
  } catch {
    /* frontmatter errors are already reported */
  }

  // Astro derives the URL from the file path (or a `slug` key); two posts
  // that slug to the same id would silently overwrite each other.
  const id = postIdFromPath(path.relative(BLOG_DIR, file).split(path.sep).join("/"), post?.data.slug);

  if (post) {
    // Parser-level checks: MDX syntax and {…}, TeX, links, literal markup,
    // bare URLs swallowing Korean particles, active HTML.
    const draft = post.data.draft === true;
    const content = await inspectContent(post.body, { lineOffset: post.bodyStartLine - 1, mdx: file.endsWith(".mdx"), draft });
    // The line rules already caught some of the same links and headings.
    findings.push(...content.findings.filter((f) => !findings.some((g) => g.rule === f.rule && g.line === f.line)));
    const cover = typeof post.data.image?.url === "string" ? resolveSiteUrl(post.data.image.url, BASE) : null;
    linking.push({ rel, draft, links: cover?.kind === "page" ? [...content.links, { ...cover, line: 1 }] : content.links });
    if (!draft) published.set(id, content.ids);
  }
  report(rel, findings);

  const problem = postIdProblem(id);
  if (problem) errors.push(`${rel}: ${problem} [post-id]`);
  if (seen.has(id)) errors.push(`${rel}: URL /${id}/ collides with ${seen.get(id)} [duplicate-slug]`);
  else seen.set(id, rel);
}

for (const { rel, draft, links } of linking) {
  report(rel, checkSiteLinks(links, { posts: published, hasFile: hasPublicFile, draft }));
  // The build gives these the size it reads from the file; check:dist fails without one.
  for (const { path: file, line, measured } of links) {
    if (!measured || !file.startsWith("images/") || !hasPublicFile(file)) continue;
    if (await localImageSize(encodeURI(BASE + file), BASE)) continue;
    const message = `${BASE}${file}의 크기를 읽을 수 없습니다. 파일이 깨지지 않았는지 확인하고, SVG라면 width와 height나 viewBox를 넣으세요`;
    report(rel, [{ severity: draft ? "warning" : "error", line, rule: "image-file", message }]);
  }
}

if (showWarnings && warnings.length > 0) console.warn(warnings.join("\n"));
if (errors.length > 0) {
  console.error(errors.join("\n"));
  console.error(`\nBlog audit failed: ${errors.length} error(s) in ${files.length} post(s).`);
  process.exit(1);
}

console.log(`Blog audit passed: ${files.length} post(s) in ${path.relative(ROOT, BLOG_DIR) || "."}.`);
if (warnings.length > 0 && !showWarnings) {
  console.log(`Context warnings: ${warnings.length}. Use --show-warnings to inspect.`);
}
