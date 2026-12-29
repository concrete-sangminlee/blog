import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createProcessor } from "@mdx-js/mdx";
import { fromHtml } from "hast-util-from-html";
import { toHtml } from "hast-util-to-html";
import katex from "katex";
import { toHast } from "mdast-util-to-hast";
import type { Root } from "hast";
import rehypeImageSize from "../../src/lib/markdown/rehype-image-size.ts";
import rehypeProse, { isLocalFile } from "../../src/lib/markdown/rehype-prose.ts";
import remarkMathFlag from "../../src/lib/markdown/remark-math-flag.ts";
import { SYNTAX_PLUGINS } from "../../src/lib/markdown/syntax.ts";
import { RANGES } from "./ranges.ts";

type Transformer = (tree: Root, file: { data: Record<string, unknown> }) => unknown;

async function run(html: string, plugins: [(options?: never) => Transformer, unknown?][]): Promise<string> {
  const tree = fromHtml(html, { fragment: true });
  for (const [plugin, options] of plugins) await plugin(options as never)(tree, { data: {} });
  return toHtml(tree);
}

for (const format of ["md", "mdx"] as const) {
  describe(`SYNTAX_PLUGINS (.${format})`, () => {
    const processor = createProcessor({ format, remarkPlugins: SYNTAX_PLUGINS });
    const html = (body: string) => toHtml(toHast(processor.parse(body)));

    it("keeps the ~ of a range, wherever it is written", () => {
      for (const body of RANGES) {
        assert.doesNotMatch(html(body), /<del>/, body);
        assert.equal(html(body).split("~").length, body.split("~").length, body);
      }
    });

    it("strikes through what stands between ~~", () => {
      assert.equal(html("~~취소~~"), "<p><del>취소</del></p>");
      assert.equal(html("~~취소(strike)~~는"), "<p><del>취소(strike)</del>는</p>");
      assert.equal(html("24~30, ~~31~35 MPa~~, 40~50"), "<p>24~30, <del>31~35 MPa</del>, 40~50</p>");
    });
  });
}

describe("rehypeImageSize", () => {
  it("adds width and height to images without them, and leaves the rest alone", async () => {
    const sizes: Record<string, { width: number; height: number }> = { "/blog/images/a.png": { width: 1600, height: 900 } };
    const html = await run(
      '<img src="/blog/images/a.png" alt="a"><img src="/blog/images/a.png" width="10" alt="b"><img src="/blog/images/missing.png" alt="c">',
      [[rehypeImageSize as never, { sizeOf: async (src: string) => sizes[src] ?? null }]],
    );
    assert.match(html, /<img src="\/blog\/images\/a.png" alt="a" width="1600" height="900">/);
    assert.match(html, /<img src="\/blog\/images\/a.png" width="10" alt="b">/, "an author's size wins");
    assert.match(html, /<img src="\/blog\/images\/missing.png" alt="c">/);
  });
});

describe("remarkMathFlag", () => {
  const hasMath = (...children: unknown[]) => {
    const file: { data: { astro?: { frontmatter?: Record<string, unknown> } } } = { data: {} };
    remarkMathFlag()({ type: "root", children } as never, file);
    return file.data.astro?.frontmatter?.["hasMath"];
  };

  it("flags everything KaTeX renders, a ```math fence included, and nothing else", () => {
    assert.equal(hasMath({ type: "paragraph", children: [{ type: "inlineMath", value: "x" }] }), true);
    assert.equal(hasMath({ type: "math", value: "x^2" }), true);
    assert.equal(hasMath({ type: "blockquote", children: [{ type: "code", lang: "math", value: "x^2 \\tag{9}" }] }), true);
    assert.equal(hasMath({ type: "code", lang: "python", value: "math.sqrt(2)" }), undefined);
    assert.equal(hasMath({ type: "code", lang: null, value: "$x$" }), undefined);
    assert.equal(hasMath({ type: "paragraph", children: [{ type: "inlineCode", value: "math" }] }), undefined);
  });
});

describe("localImageSize", () => {
  it("reads an SVG's size however long its <svg> tag or what stands before it", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "blog-svg-"));
    const cwd = process.cwd();
    // draw.io, "Include a copy of my diagram": 2.7 KB inside the tag itself.
    const diagram = `content="&lt;mxfile&gt;&lt;mxGraphModel width=&quot;1&quot; ${"dVpbc5s4".repeat(340)}&lt;/mxfile&gt;"`;
    const files = {
      "drawio.svg": `<svg xmlns="http://www.w3.org/2000/svg" version="1.1" ${diagram} width="421px" height="181px" viewBox="-0.5 -0.5 421 181"><defs/></svg>`,
      "single-quotes.svg": `<svg content='<mxfile width="9" height="9">' ${diagram} width='421px' height='181px'></svg>`,
      "header.svg": `<?xml version="1.0"?>\n<!-- ${"머리말 ".repeat(400)} -->\n<svg viewBox="0 0 30 20" width="100%"><path d="M0 0"/></svg>`,
      "spaced.svg": `<svg\n  width = "30"\n  height = "20"\n  data-height="9"></svg>`,
      "sizeless.svg": '<svg xmlns="http://www.w3.org/2000/svg"><rect width="5" height="5"/></svg>',
    };
    try {
      await mkdir(path.join(dir, "public/images"), { recursive: true });
      for (const [name, svg] of Object.entries(files)) await writeFile(path.join(dir, "public/images", name), svg);
      process.chdir(dir);
      const { localImageSize } = await import("../../src/utils/local-image-size.ts");
      const size = (name: string) => localImageSize(`/blog/images/${name}`, "/blog/");
      assert.deepEqual(await size("drawio.svg"), { width: 421, height: 181 });
      assert.deepEqual(await size("single-quotes.svg"), { width: 421, height: 181 });
      assert.deepEqual(await size("header.svg"), { width: 30, height: 20 });
      assert.deepEqual(await size("spaced.svg"), { width: 30, height: 20 });
      assert.equal(await size("sizeless.svg"), null);
    } finally {
      process.chdir(cwd);
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reads a PNG's size from public/, and returns null outside it", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "blog-img-"));
    const cwd = process.cwd();
    try {
      await mkdir(path.join(dir, "public/images/post"), { recursive: true });
      // A 3x2 PNG header is all the size reader needs.
      const png = Buffer.alloc(33);
      Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(png, 0);
      png.writeUInt32BE(3, 16);
      png.writeUInt32BE(2, 20);
      await writeFile(path.join(dir, "public/images/post/x y.png"), png);
      process.chdir(dir);
      const { localImageSize } = await import("../../src/utils/local-image-size.ts");
      assert.deepEqual(await localImageSize("/blog/images/post/x%20y.png", "/blog/"), { width: 3, height: 2 });
      assert.equal(await localImageSize("/blog/images/post/none.png", "/blog/"), null);
      assert.equal(await localImageSize("/blog/../../etc/passwd", "/blog/"), null);
      assert.equal(await localImageSize("https://example.com/a.png", "/blog/"), null);
    } finally {
      process.chdir(cwd);
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("rehypeProse links", () => {
  it("recognises links to files on this site", () => {
    for (const href of ["/blog/images/slides.pdf", "/blog/data/run.csv?v=2", "files/model.ipynb#cell"]) assert.ok(isLocalFile(href), href);
    for (const href of ["/blog/post/", "/blog/post/index.html", "https://example.com/a.pdf", "//cdn.example.com/a.pdf", "#fig.png", "mailto:a@b.c"]) {
      assert.ok(!isLocalFile(href), href);
    }
  });

  it("keeps file links out of prefetch and the client router", async () => {
    const html = await run('<a href="/blog/images/slides.pdf">PDF</a><a href="/blog/other/">post</a>', [[rehypeProse as never]]);
    assert.match(html, /<a href="\/blog\/images\/slides.pdf" data-astro-prefetch="false" data-astro-reload="">PDF<\/a>/);
    assert.match(html, /<a href="\/blog\/other\/">post<\/a>/);
  });
});

describe("rehypeProse headings", () => {
  it("names a heading by its own text, without its permalink's label", async () => {
    const html = await run('<h2 id="a">결과 비교</h2><h2 id="b" aria-label="직접 쓴 이름">나</h2>', [[rehypeProse as never]]);
    assert.match(html, /<h2 id="a" aria-label="결과 비교">결과 비교<a class="heading-anchor" href="#a" aria-label="‘결과 비교’ 섹션 링크">/);
    assert.match(html, /<h2 id="b" aria-label="직접 쓴 이름">/, "an author's label wins");
  });
});

describe("rehypeProse equation ids", () => {
  const display = (tag: string) =>
    `<span class="katex-display"><span class="katex"><span class="katex-html">x<span class="katex-tag"><span class="katex-strut"></span><span class="mord text"><span class="mord">${tag}</span></span></span></span></span></span>`;

  it("gives numbered equations an id from their tag, first one wins", async () => {
    const html = await run(display("(3.14)") + display("(3.14)") + display("(A 1)"), [[rehypeProse as never]]);
    assert.equal((html.match(/id="eq-3\.14"/g) ?? []).length, 1);
    assert.match(html, /id="eq-A-1"/);
  });

  it("gives each number of a multi-row block its own id (real KaTeX output)", async () => {
    const tex = "\\begin{align} a &= b \\tag{1} \\\\ c &= d \\tag{2} \\end{align}";
    const html = await run(katex.renderToString(tex, { displayMode: true }), [[rehypeProse as never]]);
    assert.deepEqual(html.match(/id="[^"]*"/g), ['id="eq-1"', 'id="eq-2"']);
    const single = await run(katex.renderToString("x \\tag{3.14}", { displayMode: true }), [[rehypeProse as never]]);
    assert.match(single, /^<span class="katex-display" id="eq-3\.14">/);
  });

  it("leaves unnumbered equations alone", async () => {
    const html = await run('<span class="katex-display"><span class="katex">x</span></span>', [[rehypeProse as never]]);
    assert.doesNotMatch(html, /id=/);
  });
});
