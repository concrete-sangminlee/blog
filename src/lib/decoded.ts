/**
 * `text` percent-decoded, or as it is when it holds a broken escape (a link
 * cut off inside "%ED%95%9C"). In a file of its own: the post page's
 * scripts need nothing else of links.ts, and would otherwise load the
 * whole chunk the admin shares with it.
 */
export function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
