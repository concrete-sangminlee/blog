import type { ContentReport } from "../lib/content-check.ts";
import { parsePost } from "../lib/frontmatter.ts";
import { checkSiteLinks, decoded, type SiteLink } from "../lib/links.ts";

/**
 * Links between posts, as the save and delete checks see them: a post's
 * links into other posts' #sections, and the other posts' links that a
 * change to this one would break. The CI audit checks both over all posts
 * at once; here only the posts involved are read. Framework-free so it is
 * unit-tested in Node.
 */

/** A post of the admin's list: what these checks need of it. */
export interface ListedPost {
  /** Its address: /blog/<id>/. */
  id: string;
  title: string;
  draft: boolean;
  file: { name: string; text: string };
}

/** Reads a body the way the build does (inspectContent, which the admin loads lazily). */
export type Inspect = (body: string, mdx: boolean) => Promise<Pick<ContentReport, "links" | "ids">>;

async function read(post: ListedPost, inspect: Inspect) {
  try {
    const { body } = parsePost(post.file.text);
    // The editor drops the blank lines a body starts with.
    return { ...(await inspect(body, post.file.name.endsWith(".mdx"))), blank: /^\n*/.exec(body)?.[0].length ?? 0 };
  } catch {
    return null; // unreadable frontmatter: the list reports it
  }
}

/**
 * The published posts a post's links are checked against, for
 * checkSiteLinks(). Only posts linked with a #section are read for their
 * ids; null skips that check, also for a post that can't be read.
 */
export async function linkTargets(posts: readonly ListedPost[], links: readonly SiteLink[], inspect: Inspect) {
  const targets = new Map<string, ReadonlySet<string> | null>();
  for (const post of posts) {
    if (post.draft) continue;
    const section = links.some(({ path, hash }) => hash !== "" && path === `${post.id}/`);
    targets.set(post.id, section ? ((await read(post, inspect))?.ids ?? null) : null);
  }
  return targets;
}

/**
 * Whether a text can hold a link to /<id>/, written plainly or
 * percent-encoded (what a browser's address bar gives for Hangul). Cheap,
 * so that only the few posts that may link here are parsed.
 */
export function mentions(text: string, id: string): boolean {
  const address = `/${id}/`;
  return text.includes(address) || (text.includes("%") && text.replace(/(?:%[0-9a-f]{2})+/gi, decoded).includes(address));
}

/** A link in another published post that the change to this post breaks. */
export interface IncomingLink {
  /** The linking post. */
  title: string;
  /** The line in that post's editor. */
  line: number;
  /** The #section it points at; "" for the post as a whole. */
  hash: string;
}

/**
 * Links from the other published posts to the published post `id` that
 * stop working: all of them when it goes away (deleted or made a draft:
 * `ids` undefined), otherwise those to a #section it no longer has.
 */
export async function brokenIncoming(
  others: readonly ListedPost[],
  id: string,
  ids: ReadonlySet<string> | null | undefined,
  inspect: Inspect,
): Promise<IncomingLink[]> {
  const posts = new Map<string, ReadonlySet<string> | null>();
  if (ids !== undefined) posts.set(id, ids);
  const broken = new Map<string, IncomingLink>();
  for (const post of others) {
    if (post.draft || !mentions(post.file.text, id)) continue;
    const content = await read(post, inspect);
    if (!content) continue;
    for (const link of content.links) {
      if (link.path !== `${id}/` || checkSiteLinks([link], { posts }).length === 0) continue;
      // Without the post, which section a link wanted no longer matters.
      const found = { title: post.title, line: link.line - content.blank, hash: ids === undefined ? "" : decoded(link.hash) };
      broken.set(JSON.stringify(found), found);
    }
  }
  return [...broken.values()];
}

/** “제목” 글 본문 12행(#절), one per link, for a message to the author. */
export function describeIncoming(links: readonly IncomingLink[], limit = 5): string[] {
  const shown = links.slice(0, limit).map(({ title, line, hash }) => `“${title}” 글 본문 ${line}행${hash ? `(#${hash})` : ""}`);
  return links.length > limit ? [...shown, `그 밖에 ${links.length - limit}곳`] : shown;
}
