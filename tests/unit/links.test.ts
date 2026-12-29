import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { checkSiteLinks, extractExternalLinks, PAGE_IDS } from "../../src/lib/links.ts";

describe("extractExternalLinks", () => {
  it("finds links in every syntax, once each, with line numbers", () => {
    const body = [
      "[문서](https://docs.astro.build/en/) 와 ![그림](https://example.com/a.png).",
      "자동 링크 <https://github.com/withastro> 와 그냥 https://katex.org/docs/ 도.",
      '<Figure src="https://cdn.example.org/fig.png" alt="x" /> <a href="https://docs.astro.build/en/">중복</a>',
      "",
      "[ref]: https://www.w3.org/TR/WCAG22/",
    ].join("\n");
    assert.deepEqual(extractExternalLinks(body), [
      { url: "https://docs.astro.build/en/", line: 1 },
      { url: "https://example.com/a.png", line: 1 },
      { url: "https://github.com/withastro", line: 2 },
      { url: "https://katex.org/docs/", line: 2 },
      { url: "https://cdn.example.org/fig.png", line: 3 },
      { url: "https://www.w3.org/TR/WCAG22/", line: 5 },
    ]);
  });

  it("ignores code, internal links and trailing punctuation", () => {
    const body = "```bash\ncurl https://in-code.example\n```\n`https://inline.example` [내부](/blog/x/) 끝은 https://end.example/path.";
    assert.deepEqual(extractExternalLinks(body).map((l) => l.url), ["https://end.example/path"]);
  });
});

describe("extractExternalLinks with parentheses", () => {
  it("keeps balanced parentheses that are part of the URL", () => {
    const body = "[보](https://en.wikipedia.org/wiki/Beam_(structure)) 와 https://en.wikipedia.org/wiki/Truss_(disambiguation) 참고 (https://example.com/a).";
    assert.deepEqual(extractExternalLinks(body).map((l) => l.url), [
      "https://en.wikipedia.org/wiki/Beam_(structure)",
      "https://en.wikipedia.org/wiki/Truss_(disambiguation)",
      "https://example.com/a",
    ]);
  });
});

describe("checkSiteLinks", () => {
  const link = (path: string, hash = "") => [{ path, hash, line: 3 }];
  const site = {
    posts: new Map([["beam", new Set(["결과"])], ["other", null]]),
    hasFile: (path: string) => path === "images/a.png",
  };

  it("accepts the site's pages, published posts, their sections and files", () => {
    for (const [path, hash] of [
      ["", ""],
      ["posts/", ""],
      ["beam/", ""],
      ["beam/", encodeURIComponent("결과")],
      ["beam/", "comments"],
      ["other/", "모르는-절"],
      ["images/a.png", ""],
      ["og/index.png", ""],
      ["og/beam.png", ""],
    ] as const) {
      assert.deepEqual(checkSiteLinks(link(path, hash), site), [], `${path}#${hash}`);
    }
  });

  it("reports missing posts, sections and files; a draft only gets warnings", () => {
    for (const [path, hash] of [["none/", ""], ["beam/", "없는-절"], ["images/none.png", ""], ["og/none.png", ""], ["og/beam.webp", ""]] as const) {
      const [finding] = checkSiteLinks(link(path, hash), site);
      assert.equal(`${finding?.severity}:${finding?.rule}:${finding?.line}`, "error:broken-link:3", path);
    }
    assert.equal(checkSiteLinks(link("none/"), { ...site, draft: true })[0]?.severity, "warning");
  });
});

describe("PAGE_IDS", () => {
  it("lists every id the layouts, components and scripts around a post write", () => {
    const root = new URL("../../src/", import.meta.url);
    for (const [dir, extension, id] of [
      ["components/", ".astro", /\sid="([^"]+)"/g],
      ["layouts/", ".astro", /\sid="([^"]+)"/g],
      ["scripts/", ".ts", /\.id = "([^"]+)"/g],
    ] as const) {
      for (const name of readdirSync(new URL(dir, root)).filter((file) => file.endsWith(extension))) {
        const source = readFileSync(new URL(dir + name, root), "utf8");
        for (const [, found = ""] of source.matchAll(id)) assert.ok(PAGE_IDS.has(found), `${dir}${name}: ${found}`);
      }
    }
  });
});
