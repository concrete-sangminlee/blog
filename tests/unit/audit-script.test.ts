import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const dir = mkdtempSync(path.join(tmpdir(), "blog-audit-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const filler = "기둥의 임계 하중은 경계조건과 단면에 따라 달라진다. ".repeat(32);

function write(name: string, body: string, { draft = false, image = undefined as { url: string; alt: string } | undefined } = {}) {
  const frontmatter = [
    'title: "감사 스크립트 시험용 글"',
    'description: "글 사이의 링크를 감사가 확인하는지 보는 시험용 글이다."',
    "pubDate: 2026-01-20T08:00:00+09:00",
    "tags: []",
    `draft: ${draft}`,
    `verified: ${!draft}`,
    "featured: false",
    ...(image ? [`image: ${JSON.stringify(image)}`] : []),
  ].join("\n");
  writeFileSync(path.join(dir, name), `---\n${frontmatter}\n---\n\n${body}\n\n## 하나\n\n${filler}\n\n## 둘\n\n글\n\n## 셋\n\n글\n`);
}

function audit() {
  const script = path.join(import.meta.dirname, "../../scripts/blog-quality-audit.mjs");
  return spawnSync(process.execPath, [script, `--dir=${dir}`, "--show-warnings"], { encoding: "utf8" });
}

describe("blog-quality-audit: links between posts", () => {
  it("accepts links to published posts and their sections", () => {
    write("a.md", "[글](/blog/b/) [절](/blog/b/#하나) [카드](/blog/og/b.png)");
    write("b.mdx", "[자기 글](/blog/b/#둘) ![카드](/blog/og/index.png)");
    write("draft.md", "[아직 없는 글](/blog/later/) [절](#아직)", { draft: true });
    const { status, stderr } = audit();
    assert.equal(status, 0, stderr);
    assert.match(stderr, /draft\.md:11: .*\/blog\/later\//, "a draft gets a warning");
  });

  it("reports an image whose size the build can't read, but only where the build needs it", () => {
    const url = "/blog/images/audit-test-broken.png";
    const file = path.join(import.meta.dirname, "../../public/images/audit-test-broken.png");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "not an image");
    try {
      write("a.md", `![그림](${url})\n\n<img src="${url}" alt="그림" width="4" height="3">\n\n[원본](${url})`);
      write(
        "b.mdx",
        [
          `<Figure src="${url}" alt="그림" />`,
          `<Figure src="${url}" alt="그림" width={4} />`,
          `<Figure src="${url}" alt="그림" width={4} height={3} />`,
          `<img src="${url}" alt="그림" width="4" height="3" />`,
          `[원본](${url})`,
        ].join("\n\n"),
        { image: { url, alt: "대표 그림" } },
      );
      const { status, stderr } = audit();
      assert.equal(status, 1);
      const reported = [...stderr.matchAll(/([ab]\.mdx?:\d+): .*크기를 읽을 수 없습니다.*\[image-file\]/g)].map(([, where]) => where);
      assert.deepEqual(reported.sort(), ["a.md:11", "b.mdx:12", "b.mdx:14"], stderr);
      assert.match(stderr, /failed: 3 error/);
    } finally {
      rmSync(file);
    }
  });

  it("reports links to missing or draft posts, sections and files, each once", () => {
    write("a.md", "[글](/blog/none/)\n\n[초안](/blog/draft/)\n\n[절](/blog/b/#넷)\n\n![그림](/blog/images/none.png)\n\n[경로](/posts/)");
    const { status, stderr } = audit();
    assert.equal(status, 1);
    const lines = stderr.split("\n").filter((line) => line.includes("a.md"));
    assert.deepEqual(
      lines.map((line) => /a\.md:(\d+): .*\[(.+)\]$/.exec(line)?.slice(1).join(" ")).sort(),
      ["11 broken-link", "13 broken-link", "15 broken-link", "17 broken-link", "19 base-path"],
    );
  });
});
