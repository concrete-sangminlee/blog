import { defineConfig } from "astro/config";
import mdx from "@astrojs/mdx";
import sitemap from "@astrojs/sitemap";
import expressiveCode, { pluginFramesTexts } from "astro-expressive-code";
import { pluginLineNumbers } from "@expressive-code/plugin-line-numbers";
import tailwindcss from "@tailwindcss/vite";
import { rehypeHeadingIds, unified } from "@astrojs/markdown-remark";
import remarkMath from "remark-math";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkCjkFriendlyGfmStrikethrough from "remark-cjk-friendly-gfm-strikethrough";
import rehypeKatex from "rehype-katex";
import rehypeProse from "./src/lib/markdown/rehype-prose.ts";
import remarkMathFlag from "./src/lib/markdown/remark-math-flag.ts";
import rehypeKatexStrict from "./src/lib/markdown/rehype-katex-strict.ts";
import rehypeImageSize from "./src/lib/markdown/rehype-image-size.ts";
import { localImageSize } from "./src/utils/local-image-size.ts";
import { codeBlockLabels } from "./src/lib/markdown/ec-code-labels.ts";
import { postLastModified } from "./src/lib/sitemap.ts";
import { SITE as SITE_CONFIG } from "./src/data/site.config.ts";

// Expressive Code ships English and German UI text only.
pluginFramesTexts.addLocale("ko", {
  terminalWindowFallbackTitle: "터미널",
  copyButtonTooltip: "코드 복사",
  copyButtonCopied: "복사했습니다",
});

// One source of truth for the address: src/data/site.config.ts.
const SITE = SITE_CONFIG.origin;
const BASE = `${SITE_CONFIG.base}/`;
const postDates = postLastModified(process.env["BLOG_CONTENT_DIR"] ?? "./src/content/blog", BASE);
const newestPost = [...postDates.values()].sort((a, b) => b.valueOf() - a.valueOf())[0];

export default defineConfig({
  site: SITE,
  base: BASE,
  // All internal links are rendered with a trailing slash (/post/), the
  // sitemap + canonical URLs match, and GitHub Pages serves directories
  // as-is. Setting "always" keeps Astro's own URL checks consistent.
  trailingSlash: "always",
  // Keep v5-era whitespace semantics: the "jsx" default introduced in v7
  // drops the space between adjacent inline elements in templates.
  compressHTML: true,
  // Prefetch internal links as they scroll into view so the ClientRouter
  // swaps against already-cached HTML.
  prefetch: {
    prefetchAll: true,
    defaultStrategy: "viewport",
  },
  integrations: [
    expressiveCode({
      // The site is dark-only, so ship a single code theme instead of a
      // light/dark pair whose light half could never be shown.
      themes: ["vitesse-dark"],
      defaultLocale: "ko",
      // Inline the code-block styles instead of a <link> inside <body>:
      // the client router only waits for stylesheets in <head>, so it
      // scrolled to a #section against unstyled (~420px taller) code and
      // overshot. Costs ~4 KB gzip on pages with code.
      emitExternalStylesheet: false,
      shiki: {
        // Fence names people write that Shiki knows under another name;
        // unknown names silently render as plain text.
        langAlias: {
          fortran: "fortran-free-form",
          f77: "fortran-fixed-form",
          octave: "matlab",
          cuda: "cpp",
          cu: "cpp",
          ipython: "python",
          pycon: "python",
          mathematica: "wolfram",
          vba: "vb",
        },
      },
      // Line numbers are opt-in per block: ```python showLineNumbers
      plugins: [pluginLineNumbers(), codeBlockLabels()],
      defaultProps: { showLineNumbers: false },
      styleOverrides: {
        borderRadius: "0.5rem",
        codePaddingBlock: "1rem",
        codePaddingInline: "1.25rem",
        codeFontFamily: "var(--font-mono)",
        uiFontFamily: "var(--font-body)",
        // The theme's translucent gutter colour is ~2.7:1 on the code
        // background; this keeps line numbers above WCAG AA (5.5:1).
        gutterForeground: "#8f8a83",
        // vitesse-dark's focus border is fully transparent, which hid the
        // keyboard focus ring on scrollable code blocks.
        focusBorder: "#e8a849",
        // Marked lines ({3-5} after the language) in the site's amber.
        textMarkers: { markBackground: "rgba(232, 168, 73, 0.1)", markBorderColor: "#e8a849" },
      },
    }),
    mdx(),
    sitemap({
      // The post list has nothing to index until the first post exists.
      filter: (page) => !page.includes("/admin/") && !(postDates.size === 0 && page.endsWith(`${BASE}posts/`)),
      // <lastmod> from frontmatter: a post's updatedDate (else pubDate);
      // the home and list pages change whenever the newest post does.
      serialize(item) {
        const pathname = new URL(item.url).pathname;
        const listing = pathname === BASE || pathname === `${BASE}posts/`;
        const lastmod = postDates.get(pathname) ?? (listing ? newestPost : undefined);
        // The sitemap integration normalises lastmod to UTC anyway.
        return lastmod ? { ...item, lastmod: lastmod.toISOString() } : item;
      },
    }),
  ],
  vite: {
    plugins: [tailwindcss()],
  },
  markdown: {
    processor: unified({
      // CommonMark won't close **bold** when a closing parenthesis, quote,
      // % or code span is followed directly by a Korean particle
      // (**중요(important)**는 showed the asterisks); these plugins apply
      // the CJK-friendly rule. src/lib/content-check.ts parses the same way.
      // Smartypants keeps curly quotes but leaves "--" alone, so CLI flags
      // (--force) aren't turned into em dashes.
      smartypants: { dashes: false },
      remarkPlugins: [remarkCjkFriendly, remarkCjkFriendlyGfmStrikethrough, remarkMath, remarkMathFlag],
      // Heading ids and TOC text are collected BEFORE KaTeX runs, so a
      // heading such as "## $K$ 값" yields "K 값" rather than KaTeX's
      // MathML + annotation + HTML copies ("KKK 값"). rehypeProse runs last
      // and reuses the collected text for its permalink labels.
      // rehypeKatexStrict turns TeX that KaTeX can't render into a build
      // error instead of red source text on the live page.
      // rehypeImageSize reads each /blog/images/ file's size so the page
      // doesn't reflow (and #section links don't overshoot) as images load.
      rehypePlugins: [
        rehypeHeadingIds,
        rehypeKatex,
        rehypeKatexStrict,
        [rehypeImageSize, { sizeOf: (src: string) => localImageSize(src, BASE) }],
        rehypeProse,
      ],
      remarkRehype: {
        footnoteLabel: "각주",
        // Ends in the number shown beside the arrow of a note cited again
        // ("↩2"): a link's name has to contain the text people see.
        footnoteBackLabel: (referenceIndex: number, rereferenceIndex: number) =>
          `본문 ${referenceIndex + 1}번 위치로 돌아가기${rereferenceIndex > 1 ? ` ${rereferenceIndex}` : ""}`,
      },
    }),
  },
});
