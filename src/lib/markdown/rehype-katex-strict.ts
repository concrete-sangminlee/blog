import { readFileSync } from "node:fs";
import type { Root } from "hast";
import type { VFile } from "vfile";

/**
 * Lines above the text the parser was given. Astro cuts the frontmatter and
 * the blank lines after it from a .md body, but only blanks out the
 * frontmatter of .mdx, whose line numbers are already right.
 */
function linesBeforeBody(path: string | undefined): number {
  if (!path || path.endsWith(".mdx")) return 0;
  try {
    const match = /^---\r?\n[\s\S]*?\r?\n---[ \t]*\r?\n\s*/.exec(readFileSync(path, "utf8"));
    return match ? match[0].split("\n").length - 1 : 0;
  } catch {
    return 0;
  }
}

/**
 * rehype-katex reports TeX it can't render (a typo, an undefined command)
 * only as a vfile message, which Astro discards, and ships the source in
 * red. Run right after rehypeKatex: fail the build instead, naming the
 * file, line and KaTeX's own reason.
 */
export default function rehypeKatexStrict() {
  return (_tree: Root, file: VFile) => {
    const problems = file.messages.filter((m) => m.source === "rehype-katex");
    if (problems.length === 0) return;
    const offset = linesBeforeBody(file.path);
    const details = problems
      .map((m) => {
        const cause = m.cause instanceof Error ? m.cause.message : m.reason;
        return `  line ${m.line ? m.line + offset : "?"}: ${cause}`;
      })
      .join("\n");
    file.fail(
      `KaTeX could not render ${problems.length} formula(s) in ${file.path ?? "this post"}:\n${details}\n` +
        "(`npm run audit:blog` reports every formula with its exact line before you build.)",
    );
  };
}
