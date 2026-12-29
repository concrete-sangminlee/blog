import type { APIRoute } from "astro";
import { HOME, SITE } from "@/data/site.config";
import { renderSocialCard } from "@/utils/og-image";

export const GET: APIRoute = async () => {
  const png = await renderSocialCard({
    site: SITE.title,
    title: HOME.title,
    description: HOME.description,
    tags: [],
    footer: `${new URL(SITE.origin).host}${SITE.base}`,
  });
  return new Response(new Uint8Array(png), {
    headers: { "Content-Type": "image/png" },
  });
};
