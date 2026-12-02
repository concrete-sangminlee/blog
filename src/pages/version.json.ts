import type { APIRoute } from "astro";

/**
 * Which commit this build came from. The deploy workflow polls the live
 * copy until it reports the commit it just deployed, so a Pages hiccup
 * (a deploy that "succeeded" but still serves the old site) fails loudly.
 */
export const GET: APIRoute = () =>
  new Response(JSON.stringify({ commit: process.env["GITHUB_SHA"] ?? "local" }), {
    headers: { "Content-Type": "application/json" },
  });
