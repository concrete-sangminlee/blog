/**
 * File line -> line in the body textarea. The composed file is the
 * frontmatter, one blank line, then the body without its leading blank
 * lines (serializePost).
 */
export function bodyLine(fileLine: number, text: string, body: string): number {
  const close = text.indexOf("\n---\n", 3);
  if (close < 0) return fileLine;
  const frontmatterLines = text.slice(0, close + 5).split("\n").length - 1;
  const leading = (/^\s*\n/.exec(body)?.[0].match(/\n/g) ?? []).length;
  return Math.max(1, fileLine - frontmatterLines - 1 + leading);
}
