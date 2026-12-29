import { readFile } from "node:fs/promises";
import path from "node:path";
import { imageMetadata } from "astro/assets/utils";

/**
 * Intrinsic size of an image served from public/ (e.g. /blog/images/x.webp),
 * read at build time so <img> gets width/height. Without them the page
 * reflows as images load, and a link to a #section further down lands
 * hundreds of pixels off. Null for remote or missing files.
 */
const cache = new Map<string, Promise<{ width: number; height: number } | null>>();

export function localImageSize(src: string, base: string): Promise<{ width: number; height: number } | null> {
  if (!src.startsWith(base)) return Promise.resolve(null);
  let rel: string;
  try {
    rel = decodeURI(src.slice(base.length).split(/[?#]/)[0] ?? "");
  } catch {
    return Promise.resolve(null);
  }
  // Builds run from the project root (this module is also bundled into
  // the prerender chunk, so import.meta.url would point into dist/).
  const publicDir = path.resolve(process.cwd(), "public") + path.sep;
  const file = path.join(publicDir, rel);
  if (!file.startsWith(publicDir)) return Promise.resolve(null);
  let pending = cache.get(file);
  if (!pending) {
    pending = readFile(file)
      .then((data) => imageMetadata(/\.svg$/i.test(file) ? svgHead(data) : data, src))
      .then(({ width, height }) => ({ width, height }))
      .catch(() => null);
    cache.set(file, pending);
  }
  return pending;
}

/**
 * Astro reads an SVG only if its whole <svg …> tag ends within the first
 * 1,000 bytes. draw.io keeps a copy of the diagram in that tag, and other
 * tools write a long header before it, so hand over just the attributes
 * that give the size.
 */
function svgHead(data: Buffer): Buffer {
  const tag = /<svg\s(?:[^>"']|"[^"]*"|'[^']*')*>/.exec(data.toString("utf8"))?.[0] ?? "";
  const attributes = [...tag.matchAll(/\s([\w:.-]+)\s*=\s*("[^"]*"|'[^']*')/g)];
  const size = attributes.filter(([, name = ""]) => /^(?:width|height|viewBox)$/.test(name));
  return Buffer.from(`<svg${size.map(([, name, value]) => ` ${name}=${value}`).join("")}>`);
}
