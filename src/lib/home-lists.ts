interface Listed {
  id: string;
  data: { featured: boolean };
}

const FEATURED = 3;
const RECENT = 8;

/**
 * The home page's two lists, from all posts (newest first). A featured post
 * beyond the first three goes back among the recent ones instead of
 * disappearing. `more`: some posts are in neither list.
 */
export function homeLists<T extends Listed>(posts: readonly T[]): { featured: T[]; recent: T[]; more: boolean } {
  const featured = posts.filter((post) => post.data.featured).slice(0, FEATURED);
  const recent = posts.filter((post) => !featured.includes(post)).slice(0, RECENT);
  return { featured, recent, more: posts.length > featured.length + recent.length };
}
