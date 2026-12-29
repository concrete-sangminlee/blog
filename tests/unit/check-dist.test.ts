import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { SITE } from "../../src/data/site.config.ts";

const SCRIPT = path.join(import.meta.dirname, "..", "..", "scripts", "check-dist.mjs");
const URL_BASE = `${SITE.origin}${SITE.base}`;
const temp = mkdtempSync(path.join(tmpdir(), "check-dist-"));
after(() => rmSync(temp, { recursive: true, force: true }));

/** Only the header of a PNG, which is all the check reads. */
function png(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(24);
  Buffer.from("89504e470d0a1a0a", "hex").copy(buffer);
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

/** Run check-dist on a one-page site and return what it reported. */
function check(body: string, { image = "/og/default.png", size = [1200, 630] as [number, number], scripts = {} as Record<string, string> } = {}) {
  const dist = mkdtempSync(path.join(temp, "site-"));
  const page = `<!DOCTYPE html><html lang="ko"><head><title>글</title>
<meta name="description" content="열 글자가 넘는 설명입니다.">
<link rel="canonical" href="${URL_BASE}/">
<meta property="og:image" content="${URL_BASE}${image}"></head><body><h1>글</h1>${body}</body></html>`;
  const files: Record<string, string | Buffer> = {
    "index.html": page,
    "images/a.png": png(10, 10),
    [image.slice(1)]: png(...size),
    "sitemap-index.xml": "<sitemapindex></sitemapindex>",
    ...Object.fromEntries(Object.entries(scripts).map(([name, code]) => [`_astro/${name}`, code])),
  };
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dist, name)), { recursive: true });
    writeFileSync(path.join(dist, name), content);
  }
  const { status, stderr } = spawnSync(process.execPath, [SCRIPT, dist], { encoding: "utf8" });
  return { status, stderr };
}

function passes(...args: Parameters<typeof check>) {
  assert.deepEqual(check(...args), { status: 0, stderr: "" });
}

function reports(expected: RegExp, ...args: Parameters<typeof check>) {
  const { status, stderr } = check(...args);
  assert.match(stderr, expected);
  assert.equal(status, 1);
}

describe("check-dist: markup shown as code", () => {
  it("ignores attributes in the text of a code sample", () => {
    passes('<code>&lt;img src="/images/x.png"></code> <code>&lt;a href="/posts/"></code>');
    passes('<code>&lt;div id="app"></code> <code>&lt;div id="app"></code>');
  });

  it("ignores tags in the copy button's attribute", () => {
    passes(`<button data-code="<h1>제목</h1><img src=&#x22;x.png&#x22;>"></button>`);
    passes(`<button data-code='<img src="x.png"><a id="x" id="x">'></button>`);
  });

  it("ignores comments and script, style and textarea text", () => {
    passes('<!-- <img src="x.png"> --><script>const s = \'<img src="x.png">\';</script>');
    passes('<style>/* <h1> */</style><textarea><h1></textarea>');
  });
});

describe("check-dist: real markup", () => {
  it("reports broken links", () => {
    reports(/broken href: \/blog\/nope\//, '<a href="/blog/nope/">x</a>');
    reports(/broken src: nope\.png/, '<img alt="" src="nope.png">');
    reports(/broken srcset: nope\.png/, '<img alt="" srcset="images/a.png 1x, nope.png 2x">');
    reports(/"\/posts\/" points outside the site base/, '<a href="/posts/">x</a>');
    reports(/points at missing #nope/, '<a href="#nope">x</a>');
    passes('<a href="#yes">x</a><p id="yes"></p><img alt="" src="images/a.png">');
  });

  it("reads tags after a quoted > and in any quoting", () => {
    reports(/broken href: nope/, '<a title="a > b" href="nope">x</a>');
    reports(/broken href: nope/, "<a title='a > \"b' href='nope'>x</a>");
    reports(/broken href: nope/, "<a href=nope>x</a>");
    reports(/broken href: nope/, '<a\n  class="x"\n  href="nope"\n>x</a>');
    reports(/broken href: nope/, '<p class=a"b>c</p><a href="nope">x</a>');
  });

  it("reads & in an address however it is escaped", () => {
    for (const amp of ["&", "&amp;", "&#38;", "&#x26;"]) {
      passes(`<a href="/blog/?a=1${amp}b=2#yes">x</a><p id="yes"></p>`);
      reports(/missing #no$/m, `<a href="/blog/?a=1${amp}b=2#no">x</a>`);
    }
  });

  it("goes on after a script, a comment and an empty svg title", () => {
    reports(/broken href: nope/, '<script>1</script><!-- c --><svg><title/></svg><a href="nope">x</a><svg><title>t</title></svg>');
    reports(/broken href: nope/, '<!--><a href="nope">x</a><!-- c -->');
  });

  it("reports images without alt or size", () => {
    reports(/<img> without alt: <img src="images\/a\.png">/, '<img src="images/a.png">');
    reports(/<img> without alt/, '<img title="alt=" src="images/a.png">');
    reports(/<img> without width\/height/, '<img alt="a > b" src="/blog/images/a.png">');
    reports(/<img> without width\/height/, '<img alt="" width="10" src="/blog/images/a.png">');
    passes('<img alt="a > b" src="/blog/images/a.png" width="10" height="10">');
  });

  it("reports duplicate ids and a second h1", () => {
    reports(/duplicate id\(s\): app$/m, '<div id="app"></div><p id="app"></p><p id="b"></p>');
    reports(/expected exactly one <h1>, found 2/, "<h1>둘</h1>");
  });
});

describe("check-dist: og:image size", () => {
  it("lets an author's own cover be any size", () => {
    passes("", { image: "/images/beam.png", size: [800, 400] });
  });

  it("holds generated cards to 1200×630", () => {
    passes("", { image: "/og/beam.png" });
    reports(/og\/beam\.png is 800×400, expected 1200×630/, "", { image: "/og/beam.png", size: [800, 400] });
  });
});

describe("check-dist: page weight", () => {
  // Hex digits compress to about half their length.
  const heavy = `// ${randomBytes(30 * 1024).toString("hex")}`;
  const entry = '<script type="module" src="/blog/_astro/page.js"></script>';

  it("counts what a page's script imports, but not what it loads later", () => {
    passes(entry, { scripts: { "page.js": 'import("./late.js");', "late.js": heavy } });
    for (const code of ['import{a}from"./shared.js";', "import a from `./shared.js`", 'import"./middle.js";']) {
      reports(/entry JS is 3\d\.\d KB gzipped/, entry, { scripts: { "page.js": code, "middle.js": 'export*from"./shared.js";', "shared.js": heavy } });
    }
  });
});
