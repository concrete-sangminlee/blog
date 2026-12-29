import remarkCjkFriendly from "remark-cjk-friendly";
import remarkCjkFriendlyGfmStrikethrough from "remark-cjk-friendly-gfm-strikethrough";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";

/**
 * How a post's Markdown is parsed. The build (astro.config.ts) and the
 * content check read this one list, so what the check sees is what is
 * published.
 *
 * - CommonMark won't close **bold** when a closing parenthesis, quote, %
 *   or code span is followed directly by a Korean particle
 *   (**중요(important)**는 showed the asterisks); the CJK-friendly plugins
 *   apply a rule that does.
 * - GFM also takes a single "~" for strikethrough, which crossed out what
 *   stood between two ranges (24~30 MPa … 150~200 mm). Only "~~" counts
 *   here; both plugins need the option.
 */
const STRIKETHROUGH = { singleTilde: false };
const gfm: [typeof remarkGfm, typeof STRIKETHROUGH] = [remarkGfm, STRIKETHROUGH];
const cjkStrikethrough: [typeof remarkCjkFriendlyGfmStrikethrough, typeof STRIKETHROUGH] = [remarkCjkFriendlyGfmStrikethrough, STRIKETHROUGH];

export const SYNTAX_PLUGINS = [gfm, remarkCjkFriendly, cjkStrikethrough, remarkMath];
