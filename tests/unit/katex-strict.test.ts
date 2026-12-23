import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { createMarkdownProcessor, parseFrontmatter } from "@astrojs/markdown-remark";
import { compile } from "@mdx-js/mdx";
import rehypeKatex from "rehype-katex";
import remarkMath from "remark-math";
import { VFile } from "vfile";
import rehypeKatexStrict from "../../src/lib/markdown/rehype-katex-strict.ts";

const temp = mkdtempSync(path.join(tmpdir(), "katex-strict-"));
after(() => rmSync(temp, { recursive: true, force: true }));

const HEAD = '---\ntitle: "제목"\ntags: []\n---\n';

// The parsers get the text Astro gives them: a .md body without its
// frontmatter and trimmed, an .mdx file with the frontmatter blanked out.
async function renderMd(source: string) {
  const file = path.join(temp, "post.md");
  writeFileSync(file, source);
  const processor = await createMarkdownProcessor({
    syntaxHighlight: false,
    remarkPlugins: [remarkMath],
    rehypePlugins: [rehypeKatex, rehypeKatexStrict],
  });
  await processor.render(parseFrontmatter(source).content.trim(), { fileURL: new URL(`file://${file}`) });
}

async function renderMdx(source: string) {
  const file = path.join(temp, "post.mdx");
  writeFileSync(file, source);
  const value = parseFrontmatter(source, { frontmatter: "empty-with-spaces" }).content;
  await compile(new VFile({ value, path: file }), {
    remarkPlugins: [remarkMath],
    rehypePlugins: [rehypeKatex, rehypeKatexStrict],
  });
}

describe("rehypeKatexStrict", () => {
  for (const [name, render] of [["md", renderMd], ["mdx", renderMdx]] as const) {
    it(`names the file's own line in .${name}`, async () => {
      await assert.rejects(render(`${HEAD}가 $\\foo$`), /line 5: /);
      await assert.rejects(render(`${HEAD}\n가 $\\foo$`), /line 6: /);
      await assert.rejects(render(`${HEAD}\n  \n\n가\n\n나 $\\foo$\n`), /line 10: /);
      await assert.rejects(render(`${HEAD}\n가 $\\foo$`.replaceAll("\n", "\r\n")), /line 6: /);
      await assert.doesNotReject(render(`${HEAD}\n가 $x$`));
    });
  }
});
