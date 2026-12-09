import type { APIRoute } from "astro";
import { SITE } from "@/data/site.config";
import { renderSocialCard } from "@/utils/og-image";

export const GET: APIRoute = async () => {
  const png = await renderSocialCard({
    eyebrow: "Personal Blog",
    title: SITE.title,
    description: SITE.description,
    tags: ["구조공학", "AI", "연구"],
    footer: `${new URL(SITE.origin).host}${SITE.base}`,
  });
  return new Response(new Uint8Array(png), {
    headers: { "Content-Type": "image/png" },
  });
};
