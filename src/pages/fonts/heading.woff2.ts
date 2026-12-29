import type { APIRoute } from "astro";
import { headingFont } from "@/utils/heading-font";

export const GET: APIRoute = async () => {
  const { data } = await headingFont();
  return new Response(new Uint8Array(data), { headers: { "Content-Type": "font/woff2" } });
};
