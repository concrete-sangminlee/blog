import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";

// Read as text: og-image.ts imports through the "@/" alias, which Node can't resolve.
const read = (rel: string) => readFile(new URL(`../../src/${rel}`, import.meta.url), "utf8");

it("draws social cards in the site's dark palette", async () => {
  const [card, css] = await Promise.all([read("utils/og-image.ts"), read("styles/global.css")]);
  const pairs = { bg: "bg", surface: "bg-surface", text: "text-primary", secondary: "text-secondary", muted: "text-muted", accent: "accent" };
  for (const [name, variable] of Object.entries(pairs)) {
    const drawn = new RegExp(`\\b${name}: "(#[0-9a-f]{6})"`).exec(card)?.[1];
    // The first definition is the screen's; print redefines them later.
    const site = new RegExp(`--${variable}: (#[0-9a-f]{6});`).exec(css)?.[1];
    assert.ok(site, `--${variable} in global.css`);
    assert.equal(drawn, site, name);
  }
});
