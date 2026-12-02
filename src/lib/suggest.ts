/**
 * "Did you mean…?" for the 404 page: find the post whose slug is closest
 * to the URL that wasn't found (a typo, a renamed slug, a truncated link).
 * Framework-free so it is bundled into the page and unit-tested in Node.
 */

export interface PostRef {
  id: string;
  title: string;
}

/** Levenshtein distance over Unicode code points. */
export function editDistance(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
  for (let i = 1; i <= x.length; i++) {
    const row = [i];
    for (let j = 1; j <= y.length; j++) {
      const cost = x[i - 1] === y[j - 1] ? 0 : 1;
      row[j] = Math.min((prev[j] ?? 0) + 1, (row[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost);
    }
    prev = row;
  }
  return prev[y.length] ?? 0;
}

const normalize = (value: string) => value.normalize("NFC").toLowerCase().replace(/[\s_]+/g, "-");

/**
 * Decode a path segment, tolerating a link cut off inside a percent escape
 * (long Hangul slugs often are): trailing characters are dropped until the
 * rest decodes.
 */
function decodeLenient(segment: string): string {
  for (let cut = 0; cut <= 12 && cut <= segment.length; cut++) {
    try {
      return decodeURIComponent(segment.slice(0, segment.length - cut));
    } catch {
      // keep trimming
    }
  }
  return segment;
}

/**
 * Every path segment of the request, decoded and normalised, last first:
 * /blog/posts/foo/ and /blog/foo/amp/ both contain the slug "foo".
 */
export function requestedSegments(pathname: string, base: string): string[] {
  let rest = pathname.startsWith(base) ? pathname.slice(base.length) : pathname;
  rest = rest.replace(/\/index\.html?$/, "").replace(/\.html?$/, "");
  return rest
    .split("/")
    .filter(Boolean)
    .reverse()
    .map((segment) => normalize(decodeLenient(segment)))
    .filter(Boolean);
}

/** The slug a reader was looking for, from a pathname like /blog/foo/. */
export function requestedSlug(pathname: string, base: string): string {
  return requestedSegments(pathname, base)[0] ?? "";
}

function score(id: string, wanted: string): number {
  const length = Math.max(Array.from(id).length, Array.from(wanted).length);
  let value = 1 - editDistance(id, wanted) / length;
  // A truncated or extended slug still counts as close, but below a near-
  // exact spelling: "post" should find "posts", not "mixedcase-post".
  if (Array.from(wanted).length >= 5 && (id.includes(wanted) || wanted.includes(id))) value = Math.max(value, 0.75);
  return value;
}

/**
 * Best match with a similarity of at least `threshold` (0..1), else null.
 * `wanted` is one slug or every segment of the request (earlier segments
 * win ties). A slug that contains, or is contained in, the request counts
 * as close.
 */
export function closestPost(wanted: string | readonly string[], posts: readonly PostRef[], threshold = 0.5): PostRef | null {
  const candidates = (typeof wanted === "string" ? [wanted] : wanted).filter(Boolean);
  let best: { post: PostRef; score: number } | null = null;
  for (const segment of candidates) {
    for (const post of posts) {
      const value = score(normalize(post.id), segment);
      if (!best || value > best.score) best = { post, score: value };
    }
  }
  return best && best.score >= threshold ? best.post : null;
}
