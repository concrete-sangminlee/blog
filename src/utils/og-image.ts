import { Resvg } from "@resvg/resvg-js";
import satori from "satori";
// Relative, with extensions: the unit tests import this file in plain Node.
import { breakableTitle, CARD_MARGIN, SOCIAL_IMAGE_HEIGHT, SOCIAL_IMAGE_WIDTH, titleSize } from "../lib/social-card.ts";
import { loadFont } from "./og-fonts.ts";

/**
 * Social cards are laid out with satori (flexbox → SVG with every glyph
 * converted to a path) and then rasterised to PNG with resvg, because
 * platforms reject SVG og:images.
 */

export interface SocialCardOptions {
  /** The site's name, bottom left. */
  site: string;
  title: string;
  description: string;
  tags: readonly string[];
  footer: string;
}

// Mirrors the site's dark palette (src/styles/global.css).
const palette = {
  bg: "#08080a",
  text: "#e4e0d9",
  secondary: "#9b968f",
  muted: "#85807a",
  accent: "#e8a849",
  border: "#232328",
};

type SatoriFont = Parameters<typeof satori>[1]["fonts"][number];
let fontsPromise: Promise<SatoriFont[]> | null = null;

function loadFonts(): Promise<SatoriFont[]> {
  fontsPromise ??= Promise.all([loadFont("sans"), loadFont("sansBold"), loadFont("serif"), loadFont("wordmark")]).then(
    ([sans, sansBold, serif, wordmark]) => [
      { name: "Pretendard", data: sans, weight: 400, style: "normal" },
      { name: "Pretendard", data: sansBold, weight: 700, style: "normal" },
      { name: "Noto Serif KR", data: serif, weight: 600, style: "normal" },
      { name: "Newsreader", data: wordmark, weight: 600, style: "normal" },
    ],
  );
  return fontsPromise;
}

type Node = {
  type: string;
  props: { style?: Record<string, unknown>; children?: Node | string | (Node | string)[] };
};

const h = (
  type: string,
  style: Record<string, unknown>,
  children?: Node | string | (Node | string)[],
): Node => ({ type, props: { style, ...(children !== undefined && { children }) } });

/** The post's own header at card size: tags, title, description, site name and date. */
function card(options: SocialCardOptions): Node {
  return h(
    "div",
    {
      width: "100%",
      height: "100%",
      // satori defaults to content-box: without this the padding pushes the
      // footer row off the 1200×630 canvas.
      boxSizing: "border-box",
      display: "flex",
      flexDirection: "column",
      justifyContent: "space-between",
      backgroundColor: palette.bg,
      fontFamily: "Pretendard",
      color: palette.text,
      padding: `72px ${CARD_MARGIN}px 64px`,
    },
    [
      h("div", { display: "flex", flexDirection: "column" }, [
        ...(options.tags.length > 0
          ? [
              h(
                "div",
                { marginBottom: 20, fontSize: 28, fontWeight: 700, color: palette.accent, lineClamp: 1, display: "block" },
                options.tags.slice(0, 4).join(" · "),
              ),
            ]
          : []),
        h(
          "div",
          {
            // Two satori traps. Noto Serif KR draws the whole title, Latin
            // included: with Newsreader in the list, lines holding Latin came
            // out about 20% taller than the others. And no textWrap: "balance"
            // here: it put a ":" at the start of a line.
            fontFamily: "Noto Serif KR",
            fontSize: titleSize(options.title),
            fontWeight: 600,
            lineHeight: 1.28,
            letterSpacing: -2.5,
            wordBreak: "keep-all",
            lineClamp: 3,
            display: "block",
          },
          breakableTitle(options.title),
        ),
        h(
          "div",
          {
            marginTop: 24,
            fontSize: 30,
            lineHeight: 1.55,
            color: palette.secondary,
            wordBreak: "keep-all",
            textWrap: "balance",
            lineClamp: 2,
            display: "block",
          },
          options.description,
        ),
      ]),
      h(
        "div",
        {
          display: "flex",
          alignItems: "baseline",
          justifyContent: "space-between",
          flexShrink: 0,
          borderTop: `2px solid ${palette.border}`,
          paddingTop: 28,
        },
        [
          h("div", { fontFamily: "Newsreader", fontSize: 32, fontWeight: 600, letterSpacing: -0.5 }, options.site),
          h("div", { flexShrink: 0, fontSize: 26, color: palette.muted }, options.footer),
        ],
      ),
    ],
  );
}

export async function renderSocialCard(options: SocialCardOptions): Promise<Buffer> {
  const missing = new Set<string>();
  const svg = await satori(card(options) as Parameters<typeof satori>[0], {
    width: SOCIAL_IMAGE_WIDTH,
    height: SOCIAL_IMAGE_HEIGHT,
    fonts: await loadFonts(),
    // Where a part's own font lacks a glyph, satori tries the other fonts
    // above, and asks for more only when none has it (emoji, rare scripts):
    // that one comes out as a box, so tell the author at build time.
    loadAdditionalAsset: async (_code: string, segment: string) => {
      if (segment.replaceAll("\u200B", "")) missing.add(segment);
      return [];
    },
  });
  if (missing.size > 0) {
    console.warn(
      `[social-card] "${options.title}": the card fonts have no glyphs for ${[...missing].map((s) => `"${s}"`).join(", ")}; they will show as boxes on the card.`,
    );
  }
  const resvg = new Resvg(svg, { font: { loadSystemFonts: false } });
  return resvg.render().asPng();
}
