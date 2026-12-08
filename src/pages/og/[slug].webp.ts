import type { APIRoute, GetStaticPaths } from "astro";
import { cardOptionsFor } from "@/utils/social-card-options";
import { renderSocialCardThumbnail } from "@/utils/og-image";
import { getAllPosts, type BlogPost } from "@/utils/posts";

// Small raster twin of /og/[slug].png, used as the post-card thumbnail.
export const getStaticPaths: GetStaticPaths = async () => {
  const posts = await getAllPosts();
  return posts.map((post) => ({ params: { slug: post.id }, props: { post } }));
};

export const GET: APIRoute<{ post: BlogPost }> = async ({ props }) => {
  const webp = await renderSocialCardThumbnail(cardOptionsFor(props.post));
  return new Response(new Uint8Array(webp), { headers: { "Content-Type": "image/webp" } });
};
