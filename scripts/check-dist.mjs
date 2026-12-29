#!/usr/bin/env node
/**
 * Verify a built site before it ships:
 *
 * - every internal link, image, stylesheet and script resolves to a file
 *   in the build, and every `#fragment` points at an id that exists;
 * - every indexable page has one <h1>, a title, a description, a canonical
 *   URL and valid JSON-LD; no page has duplicate ids or images without alt,
 *   and images from public/images carry their width and height;
 * - og:image files exist and generated cards are exactly 1200×630 PNGs;
 * - the heading font has every Hangul syllable of every page's h1 to h4,
 *   and stays small;
 * - the sitemap lists only pages that exist, and never the admin or 404;
 * - each page stays within a gzipped weight budget for HTML, render-
 *   blocking CSS and entry JS with everything it imports (images, the
 *   other fonts and import() load later, so they're not counted).
 *
 *   node scripts/check-dist.mjs [dist-dir]
 */
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { SITE as SITE_CONFIG } from "../src/data/site.config.ts";
import { missingHangul } from "../src/lib/heading-glyphs.ts";

const SITE = SITE_CONFIG.origin;
const BASE = `${SITE_CONFIG.base}/`;
const distDir = path.resolve(process.argv[2] ?? "dist");

// Gzipped bytes. Generous on purpose: they catch a stray dependency or an
// accidentally inlined asset, not normal growth. Measured at introduction:
// post page 10 KB HTML / 38 KB CSS / 6 KB JS; admin 43 KB JS.
const BUDGET = {
  html: 60 * 1024,
  css: 70 * 1024,
  js: 25 * 1024,
  adminJs: 90 * 1024,
  // Not gzipped: WOFF2 is compressed already. About 600 syllables; the four
  // example posts need 22 KB.
  headingFont: 120 * 1024,
};

const errors = [];
const fail = (file, message) => errors.push(`${file}: ${message}`);

async function walk(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries.filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name));
}

async function exists(file) {
  try {
    return (await stat(file)).isFile();
  } catch {
    return false;
  }
}

/** Map a site URL path (/blog/x/) to the file GitHub Pages would serve. */
async function resolveFile(urlPath) {
  if (!urlPath.startsWith(BASE)) return null;
  const rel = decodeURIComponent(urlPath.slice(BASE.length));
  const candidate = path.join(distDir, rel);
  if (!candidate.startsWith(distDir)) return null;
  if (urlPath.endsWith("/")) {
    const index = path.join(candidate, "index.html");
    return (await exists(index)) ? index : null;
  }
  if (await exists(candidate)) return candidate;
  return null;
}

const decode = (value) =>
  value
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    // Astro writes & and quotes as &#38; and &#39;, Markdown as &#x26; and &#x22;.
    .replace(/&#(?:x([\da-f]{1,5})|(\d{1,6}));/gi, (_, hex, dec) => String.fromCodePoint(hex ? parseInt(hex, 16) : dec))
    .replace(/&amp;/g, "&");

// Elements whose content is text to the browser, not markup.
const RAW_TEXT = new Set(["script", "style", "title", "textarea"]);

/**
 * The start tags of a page, as the browser would see them. Code samples in
 * a post contain `src="…"` in their text and whole `<img …>` tags in the
 * copy button's attribute, so attributes can't be matched on the raw HTML.
 * Attribute values are as written (still escaped); one without `=` is
 * undefined.
 */
function parseTags(html) {
  const tags = [];
  const open = /<!--|<([a-z][^\s/>]*)/gi;
  const attribute = /[\s/]*([^\s/>][^\s/>=]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/y;
  for (let match = open.exec(html); match; match = open.exec(html)) {
    if (!match[1]) {
      // From inside the opening dashes: "<!-->" is already a whole comment.
      const end = html.indexOf("-->", open.lastIndex - 2);
      if (end !== -1) open.lastIndex = end + 3;
      continue;
    }
    const attrs = new Map();
    let end = open.lastIndex;
    attribute.lastIndex = end;
    for (let attr = attribute.exec(html); attr; attr = attribute.exec(html)) {
      const key = attr[1].toLowerCase();
      if (!attrs.has(key)) attrs.set(key, attr[2] ?? attr[3] ?? attr[4]);
      end = attribute.lastIndex;
    }
    end = html.indexOf(">", end) + 1 || html.length;
    const name = match[1].toLowerCase();
    const source = html.slice(match.index, end);
    tags.push({ name, attrs, source, end });
    open.lastIndex = end;
    // "/>" really closes these inside an <svg>.
    if (RAW_TEXT.has(name) && !source.endsWith("/>")) {
      const close = new RegExp(`</${name}[\\s/>]`, "gi");
      close.lastIndex = end;
      open.lastIndex = close.exec(html)?.index ?? end;
    }
  }
  return tags;
}

/** What a reader sees of the h1 to h4s: their text, without tags (an attribute may hold a ">"). */
function headingTexts(html, tags) {
  return tags
    .filter(({ name }) => /^h[1-4]$/.test(name))
    .map(({ name, end }) => {
      const close = html.toLowerCase().indexOf(`</${name}`, end);
      const inner = html.slice(end, close === -1 ? undefined : close);
      return decode(inner.replace(/<(?:"[^"]*"|'[^']*'|[^'">])*>/g, "")).replace(/\s+/g, " ").trim();
    });
}

const pageCache = new Map();
async function readPage(file) {
  if (!pageCache.has(file)) {
    const html = await readFile(file, "utf8");
    const tags = parseTags(html);
    const ids = tags.flatMap(({ attrs }) => (attrs.has("id") ? [decode(attrs.get("id") ?? "")] : []));
    pageCache.set(file, { html, tags, ids, idSet: new Set(ids) });
  }
  return pageCache.get(file);
}

function pngSize(buffer) {
  const signature = "89504e470d0a1a0a";
  if (buffer.subarray(0, 8).toString("hex") !== signature) return null;
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

async function checkUrl(file, raw, attr) {
  const fail = (_, message) => errors.push(`${path.relative(distDir, file)}: ${message}`);
  const value = decode(raw.trim());
  if (!value || /^(?:mailto:|tel:|data:|javascript:|blob:)/i.test(value)) return;

  let url;
  try {
    url = new URL(value, `${SITE}${BASE}${path.relative(distDir, path.dirname(file)).split(path.sep).join("/")}/`);
  } catch {
    fail(file, `unparseable ${attr} "${value}"`);
    return;
  }
  if (url.origin !== SITE) return; // external: not checked offline
  // The owner's homepage shares the github.io origin; it's another site.
  if (url.pathname === "/" && !url.search && !url.hash) return;
  if (!url.pathname.startsWith(BASE)) {
    fail(file, `${attr} "${value}" points outside the site base ${BASE}`);
    return;
  }

  // A bare "#id" always refers to the current document (404.html lives at
  // the root but is served for every missing URL).
  const target = value.startsWith("#") ? file : await resolveFile(url.pathname);
  if (!target) {
    fail(file, `broken ${attr}: ${value}`);
    return;
  }
  if (url.hash && url.hash !== "#" && target.endsWith(".html")) {
    // Browsers match the fragment as written first, then percent-decoded.
    // GFM writes Korean footnote ids encoded in both the id and the href
    // (id="user-content-fn-%EC%B6%9C%EC%B2%98"), which is valid.
    const raw = url.hash.slice(1);
    const id = decodeURIComponent(raw);
    const { idSet } = await readPage(target);
    if (!idSet.has(id) && !idSet.has(raw)) fail(file, `${attr} "${value}" points at missing #${id}`);
  }
}

async function checkPage(file) {
  const { html, tags, ids, idSet } = await readPage(file);
  const rel = path.relative(distDir, file);
  const isAdmin = rel.startsWith(`admin${path.sep}`);
  const noIndex = /<meta name="robots" content="noindex/.test(html);

  for (const { attrs } of tags) {
    for (const attr of ["href", "src"]) await checkUrl(file, attrs.get(attr) ?? "", attr);
    for (const part of (attrs.get("srcset") ?? "").split(",")) {
      await checkUrl(file, part.trim().split(/\s+/)[0] ?? "", "srcset");
    }
  }

  if (!/<html lang="[^"]+"/.test(html)) fail(rel, "missing <html lang>");
  if (!/<title>[^<]+<\/title>/.test(html)) fail(rel, "missing <title>");

  const dupes = [...idSet].filter((id) => ids.indexOf(id) !== ids.lastIndexOf(id));
  if (dupes.length) fail(rel, `duplicate id(s): ${dupes.join(", ")}`);

  for (const { attrs, source } of tags.filter(({ name }) => name === "img")) {
    if (attrs.get("alt") === undefined) fail(rel, `<img> without alt: ${source.slice(0, 80)}`);
    // Images from public/images get their size at build time; without it
    // the page reflows as they load and #section links overshoot.
    const sized = ["width", "height"].every((side) => /^\d+$/.test(attrs.get(side) ?? ""));
    if (attrs.get("src")?.startsWith(`${BASE}images/`) && !sized) {
      fail(rel, `<img> without width/height: ${source.slice(0, 100)}`);
    }
  }

  const gz = (bytes) => gzipSync(bytes).length;
  const kb = (n) => `${(n / 1024).toFixed(1)} KB`;
  const weights = { html: gz(html), css: 0, js: 0 };
  const assets = new Set(
    [...html.matchAll(/<(?:link\b[^>]*\brel="stylesheet"[^>]*\bhref|script\b[^>]*\bsrc)="(\/blog\/_astro\/[^"]+)"/g)].map((m) => m[1]),
  );
  // A Set visits what is added on the way: a shared chunk loads with the
  // script that imports it, though no tag names it.
  for (const asset of assets) {
    const file = await resolveFile(asset);
    if (!file) continue;
    const content = await readFile(file);
    weights[asset.endsWith(".css") ? "css" : "js"] += gz(content);
    if (!asset.endsWith(".js")) continue;
    for (const [, name] of content.toString().matchAll(/\b(?:from|import)\s*["'`]\.\/([^"'`]+\.js)["'`]/g)) assets.add(`${path.posix.dirname(asset)}/${name}`);
  }
  // Every named view transition adds a ~2.4 KB style block to <head>; a
  // list that names all its cards grows by that per post.
  const transitions = (html.match(/view-transition-name:/g) ?? []).length;
  if (transitions > 20) fail(rel, `${transitions} view-transition names (each adds a style block); name only the first cards`);
  const jsBudget = isAdmin ? BUDGET.adminJs : BUDGET.js;
  if (weights.html > BUDGET.html) fail(rel, `HTML is ${kb(weights.html)} gzipped (budget ${kb(BUDGET.html)})`);
  if (weights.css > BUDGET.css) fail(rel, `render-blocking CSS is ${kb(weights.css)} gzipped (budget ${kb(BUDGET.css)})`);
  if (weights.js > jsBudget) fail(rel, `entry JS is ${kb(weights.js)} gzipped (budget ${kb(jsBudget)})`);

  if (isAdmin) {
    if (!/http-equiv="Content-Security-Policy"/.test(html)) fail(rel, "admin page lost its Content-Security-Policy");
    if (/<script(?![^>]*\ssrc=)[^>]*>(?!\s*<\/script>)/.test(html.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>/g, ""))) {
      fail(rel, "admin page has an inline script, which its CSP blocks");
    }
    return;
  }

  for (const { heading, missing } of missingHangul(html, headingTexts(html, tags))) {
    fail(
      rel,
      `제목 "${heading}"에 제목 글꼴에 없는 글자(${missing.join("")})가 있어 두 글꼴이 섞여 보입니다. src/utils/heading-font.ts의 FIXED에 이 제목을 추가하세요`,
    );
  }
  if (noIndex) return;

  const h1s = tags.filter(({ name }) => name === "h1").length;
  if (h1s !== 1) fail(rel, `expected exactly one <h1>, found ${h1s}`);
  if (!/<meta name="description" content="[^"]{10,}"/.test(html)) fail(rel, "missing meta description");
  if (!/<link rel="canonical" href="https:\/\/[^"]+"/.test(html)) fail(rel, "missing canonical URL");

  for (const block of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    try {
      JSON.parse(block[1]);
    } catch (error) {
      fail(rel, `invalid JSON-LD: ${error.message}`);
    }
  }

  const ogImage = html.match(/<meta property="og:image" content="([^"]+)"/)?.[1];
  if (!ogImage) {
    fail(rel, "missing og:image");
  } else {
    const url = new URL(decode(ogImage));
    if (url.origin === SITE) {
      const image = await resolveFile(url.pathname);
      if (!image) fail(rel, `og:image ${ogImage} does not exist`);
      else if (url.pathname.startsWith(`${BASE}og/`)) {
        // Only generated cards: an author's own cover may be any size.
        const size = pngSize(await readFile(image));
        if (!size || size.width !== 1200 || size.height !== 630) {
          fail(rel, `og:image ${ogImage} is ${size ? `${size.width}×${size.height}` : "not a PNG"}, expected 1200×630`);
        }
      }
    }
  }
}

async function checkSitemap() {
  const index = path.join(distDir, "sitemap-index.xml");
  if (!(await exists(index))) {
    fail("sitemap-index.xml", "missing");
    return;
  }
  const files = (await walk(distDir)).filter((f) => /sitemap-\d+\.xml$/.test(f));
  for (const file of files) {
    const xml = await readFile(file, "utf8");
    for (const [, loc] of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
      const url = new URL(loc);
      // Whole path segments only: a post called admin-notes is fine.
      if (new RegExp(`^${BASE}(?:admin|404)(?:/|\\.html$|$)`).test(url.pathname)) fail(path.basename(file), `lists ${loc}`);
      else if (!(await resolveFile(url.pathname))) fail(path.basename(file), `lists missing page ${loc}`);
    }
  }
}

async function checkHeadingFont() {
  const file = path.join(distDir, "fonts", "heading.woff2");
  const size = await stat(file).then((s) => s.size, () => 0);
  if (size > BUDGET.headingFont) {
    const kb = (n) => Math.ceil(n / 1024);
    fail("fonts/heading.woff2", `제목 글꼴이 ${kb(size)}KB로 한도 ${kb(BUDGET.headingFont)}KB를 넘습니다. 모든 쪽이 먼저 받는 파일이니 src/utils/heading-font.ts에서 담는 글자를 줄이세요`);
  }
}

const all = await walk(distDir);
const pages = all.filter((f) => f.endsWith(".html"));
for (const page of pages) await checkPage(page);
await checkSitemap();
await checkHeadingFont();

if (errors.length) {
  console.error(errors.join("\n"));
  console.error(`\ncheck-dist: ${errors.length} problem(s) in ${path.relative(process.cwd(), distDir)}`);
  process.exit(1);
}
console.log(`check-dist: ${pages.length} pages, ${all.length} files OK (${path.relative(process.cwd(), distDir)})`);
