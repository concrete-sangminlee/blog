import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { createProcessor } from "@mdx-js/mdx";
import { fromHtml } from "hast-util-from-html";
import { toHtml } from "hast-util-to-html";
import { toString } from "hast-util-to-string";
import katex from "katex";
import { toHast } from "mdast-util-to-hast";
import type { Element, Root } from "hast";
import { SKIP, visit } from "unist-util-visit";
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

// All of these read KaTeX's real output: its class names are not an API, and
// a rename would otherwise go unnoticed until a phone shows it.
describe("rehypeProse display formulas", () => {
  const find = (node: Element | Root, name: string): Element[] => {
    const found: Element[] = [];
    visit(node, "element", (el) => {
      if ((el.properties["className"] as string[] | undefined)?.includes(name)) found.push(el);
    });
    return found;
  };
  const render = (tex: string) => {
    const tree = fromHtml(katex.renderToString(tex, { displayMode: true }), { fragment: true });
    rehypeProse()(tree, { data: {} });
    const [html] = find(tree, "katex-html");
    assert.ok(html);
    return { html, parts: html.children as Element[] };
  };
  const names = (nodes: Element[]) => nodes.map((node) => (node.properties["className"] as string[])[0]);
  /** What each unbreakable piece of a formula draws. */
  const pieces = (parent: Element) => (parent.children as Element[]).map((child) => toString(child).replace(/[\u200b\s]/g, ""));

  it("puts the formula in one box and its number beside it", () => {
    const { html, parts } = render("a = b + c \\tag{7}");
    assert.deepEqual(names(parts), ["eq-body", "katex-tag"]);
    const [body, tag] = parts as [Element, Element];
    assert.deepEqual(names(body.children as Element[]), ["katex-base", "katex-base", "katex-base"]);
    // The box may take focus, so only what it holds is hidden from screen readers.
    assert.equal(html.properties["ariaHidden"], undefined);
    assert.equal(body.properties["ariaHidden"], undefined);
    for (const part of [...(body.children as Element[]), tag]) assert.equal(part.properties["ariaHidden"], "true");
    assert.deepEqual(names(render("a = b").parts), ["eq-body"]);
  });

  it("does not let a formula wrap inside brackets", () => {
    const { parts } = render("\\int (a - b)\\,c + [d - (e + f)] = g");
    assert.deepEqual(pieces(parts[0] as Element), ["∫(a−b)c+", "[d−(e+f)]=", "g"]);
    // A bracket \\left opens and "\\right." closes, or that nothing closes, holds up nothing.
    assert.deepEqual(pieces(render("\\left\\{ a + b \\right. = c + d").parts[0] as Element).slice(1), ["c+", "d"]);
    assert.deepEqual(pieces(render("(a + b = c").parts[0] as Element), ["(a+", "b=", "c"]);
  });

  it("keeps statements set apart by \\qquad whole", () => {
    const body = render("M = a, \\qquad V = b \\tag{3}").parts[0] as Element;
    assert.deepEqual(names(body.children as Element[]), ["eq-part", "eq-part"]);
    assert.deepEqual((body.children as Element[]).map(pieces), [["M=", "a,"], ["V=", "b"]]);
    // Every box keeps the strut that gives its line the right height.
    for (const box of find(body, "katex-base")) assert.deepEqual(names(box.children as Element[])[0], "katex-strut");
    assert.deepEqual(names((render("(a \\qquad b) = c").parts[0] as Element).children as Element[]), ["katex-base", "katex-base"]);
  });
});

describe("rehypeProse tables", () => {
  const table = (columns: number) => `<table><tr>${"<td>1</td>".repeat(columns)}</tr></table>`;
  const prose = (html: string) => run(html, [[rehypeProse as never]]);

  it("turns the paragraph \"표 2. …\" above a table into its caption and gives it an id", async () => {
    const wrapped = '<div class="table-scroll" tabindex="0" role="region" aria-label="표 2 (가로로 스크롤 가능)"><table>';
    for (const [paragraph, rest] of [
      ["<p>표 2. 처짐 <a href=\"/blog/a/\">자료</a></p>", ' 처짐 <a href="/blog/a/">자료</a>'],
      ["<p><strong>표 2.</strong> 처짐</p>", " 처짐"],
      ["<p><strong>표 2. 처짐</strong></p>", "<strong> 처짐</strong>"],
    ] as const) {
      const html = await prose(`${paragraph}\n${table(2)}\n<p>다음</p>`);
      assert.ok(html.startsWith(`<figure id="tbl-2" class="table-figure"><figcaption><span class="caption-number">표 2.</span>${rest}</figcaption>${wrapped}`), html);
      assert.match(html, /<\/figure>\n<p>다음<\/p>$/);
    }
    assert.match(await prose(`<p>표 <strong>2</strong>. 처짐</p>${table(2)}`), /id="tbl-2" class="table-figure"><figcaption>표 <strong>2<\/strong>\. 처짐</);
  });

  it("leaves other paragraphs alone, and names tables apart", async () => {
    const html = await prose(`<p>표 2에서 보듯</p>${table(2)}<p>표 1. 가</p>${table(2)}<p>표 1. 나</p>${table(2)}`);
    assert.match(html, /^<p>표 2에서 보듯<\/p><div class="table-scroll" tabindex="0" role="region" aria-label="1번째 표 \(가로로 스크롤 가능\)">/);
    assert.equal((html.match(/id="tbl-1"/g) ?? []).length, 1, "the first table with a number keeps it");
    assert.equal((html.match(/<figure/g) ?? []).length, 2);
  });

  it("still processes what is in the cells of a captioned table", async () => {
    const html = await prose('<p>표 1. 가</p><table><tr><td><a href="https://a.example/">가</a></td></tr></table>');
    assert.match(html, /<a href="https:\/\/a\.example\/" rel="noopener noreferrer">/);
  });

  it("marks tables whose first column should stay in place", async () => {
    assert.match(await prose(table(4)), /class="table-scroll"/);
    assert.match(await prose(table(5)), /class="table-scroll wide"/);
  });
});

describe("rehypeProse particles", () => {
  const inline = (tex: string) => katex.renderToString(tex);
  /** The page's text with each unbreakable piece in ‹…›. */
  const glued = async (html: string) => {
    const tree = fromHtml(await run(html, [[rehypeProse as never]]), { fragment: true });
    visit(tree, "element", (el, index, parent) => {
      const names = (el.properties["className"] as string[] | undefined) ?? [];
      if (names.includes("katex-mathml") && parent) {
        parent.children.splice(index ?? 0, 1);
        return [SKIP, index ?? 0];
      }
      if (names.includes("glue")) el.children = [{ type: "text", value: "‹" }, ...el.children, { type: "text", value: "›" }];
      if (names.includes("loose")) el.children = [{ type: "text", value: "(" }, ...el.children, { type: "text", value: ")" }];
      return undefined;
    });
    return toString(tree).replace(/\u200b/g, "");
  };

  it("keeps the particle and an opening bracket with an inline formula", async () => {
    assert.equal(await glued(`<p>좌표 ${inline("\\xi")}에서 (${inline("x")}, 즉) ${inline("w")} 값</p>`), "좌표 ‹ξ에서› ‹(x,› 즉) w 값");
    assert.equal(await glued(`<p>${inline("w")}(처짐)는</p>`), "w(처짐‹)는›", "a bracket after the formula may start a line");
  });

  it("keeps a short formula whole even with nothing beside it", async () => {
    assert.equal(await glued(`<p>${inline("a - b = 0")} 하나, ${inline("d = a_1 + b_1 + c_1 + e_1")} 값</p>`), "‹a−b=0› 하나, d=a1+b1+c1+e1 값");
  });

  it("lets a long formula wrap, but not before its last piece", async () => {
    assert.equal(await glued(`<p>${inline("N_1 = (1 - x)/2")}이고</p>`), "‹N1=(1−x)/2이고›");
    assert.equal(await glued(`<p>${inline("d = a_1 + b_1 + c_1 + e_1")}다</p>`), "‹(d=a1+b1+c1+)e1다›");
  });

  it("keeps the particle after bold text or a link that ends in a formula", async () => {
    assert.equal(await glued(`<p><strong>${inline("K")}</strong>는 <a href="#a">기호 ${inline("\\kappa")}</a>도 크다</p>`), "‹K는› ‹기호 κ도› 크다");
    assert.equal(await glued(`<p><strong>얇은 보에서 요소가 만족할 조건 ${inline("a = b")}</strong>를</p>`), "‹(얇은 보에서 요소가 만족할 조건 )‹a=b›를›");
    // Nothing touches it, but in .glue it needs no word joiner, which would take on what follows.
    assert.equal(await glued(`<p><a href="#a">기호 ${inline("\\kappa")}</a> 값</p>`), "‹기호 κ› 값");
  });

  it("keeps a footnote number with the formula before it, and a particle after either", async () => {
    const ref = '<sup><a href="#fn-1" data-footnote-ref>1</a></sup>';
    assert.equal(await glued(`<p>${inline("x")}${ref} 끝, ${inline("y")}에서${ref} 끝, ${inline("z")}${ref}는 끝</p>`), "‹x1› 끝, ‹y에서1› 끝, ‹z1는› 끝");
  });

  it("keeps the particle after a bracket, quote or % in plain text, and leaves code alone", async () => {
    assert.equal(await glued("<p>계수(rank)가 0.03%다. “잠김”이라는 (예) 값</p>"), "계수(rank‹)가› 0.03‹%다›. “잠김‹”이라는› (예) 값");
    assert.equal(await glued("<p><code>f(x)는</code></p><pre>f(x)는</pre>"), "f(x)는f(x)는");
  });
});
