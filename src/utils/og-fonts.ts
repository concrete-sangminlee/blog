import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Font files the build itself needs: satori draws the social cards with
 * them, and src/utils/heading-font.ts cuts the site's heading font from
 * the serif.
 *
 * Both need TTFs with full Hangul coverage. The npm packages that ship
 * them weigh up to 72 MB, so each file is downloaded once from jsDelivr's
 * npm mirror, pinned to an exact version AND a SHA-256 digest, then cached
 * on disk. A changed or corrupted file fails the build loudly rather than
 * rendering tofu. All of them are under the SIL Open Font License.
 *
 * Offline builds: drop the .ttf files into the cache directory (or point
 * OG_FONT_DIR at a folder that has them) and nothing is fetched.
 */
const CDN = "https://cdn.jsdelivr.net/npm";

const FONTS = {
  sans: {
    url: `${CDN}/pretendard@1.3.9/dist/public/static/alternative/Pretendard-Regular.ttf`,
    sha256: "6d0af5258997aec7354a6e340fc2325ba321c410ca48b3af858c8c3d6e92a324",
  },
  sansBold: {
    url: `${CDN}/pretendard@1.3.9/dist/public/static/alternative/Pretendard-Bold.ttf`,
    sha256: "c16b88c670d23e83fa1170c954cbc4822d3b8dad3c3cde15d798a94b43d97985",
  },
  /** Noto Serif KR SemiBold: card titles, and the Hangul of the site's headings. */
  serif: {
    url: `${CDN}/@expo-google-fonts/noto-serif-kr@0.4.4/600SemiBold/NotoSerifKR_600SemiBold.ttf`,
    sha256: "c90355bc25788bb5f00d774b9f6f073b18c88964f8932f1357296799f003d77c",
  },
  /** Newsreader SemiBold: the site's name on cards, as in the page header. */
  wordmark: {
    url: `${CDN}/@expo-google-fonts/newsreader@0.4.1/600SemiBold/Newsreader_600SemiBold.ttf`,
    sha256: "fa2454510bfab4a50433078653ab6672a73cb933990f7bdc9fd5b9d6cd766bed",
  },
} as const;

const cacheDir = () => process.env["OG_FONT_DIR"] ?? path.join(process.cwd(), "node_modules", ".cache", "og-fonts");

const sha256 = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

async function readVerified(file: string, expected: string): Promise<Buffer | null> {
  try {
    const data = await readFile(file);
    return sha256(data) === expected ? data : null;
  } catch {
    return null;
  }
}

async function download(url: string, attempts = 3): Promise<Buffer> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
    }
  }
  throw new Error(`Could not download ${url}: ${String(lastError)}`);
}

async function fetchFont(font: { url: string; sha256: string }): Promise<Buffer> {
  const dir = cacheDir();
  const file = path.basename(font.url);
  const target = path.join(dir, file);
  const cached = await readVerified(target, font.sha256);
  if (cached) return cached;

  const data = await download(font.url);
  const digest = sha256(data);
  if (digest !== font.sha256) {
    throw new Error(
      `${file}: SHA-256 mismatch (expected ${font.sha256}, got ${digest}). ` +
        "Refusing to use an unverified font.",
    );
  }
  await mkdir(dir, { recursive: true });
  // Write-then-rename so a concurrent or interrupted build never leaves a
  // truncated file behind.
  const temp = `${target}.${process.pid}.tmp`;
  await writeFile(temp, data);
  await rename(temp, target);
  return data;
}

const loaded = new Map<keyof typeof FONTS, Promise<Buffer>>();

export function loadFont(name: keyof typeof FONTS): Promise<Buffer> {
  let font = loaded.get(name);
  if (!font) loaded.set(name, (font = fetchFont(FONTS[name])));
  return font;
}
