import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { bibtex, bibtexEscape, citationKey, plainCitation } from "../../src/lib/citation.ts";

const input = {
  id: "단순보-처짐-beam-deflection",
  title: "단순보 처짐 & 50% 하중: $wL^4$ 검증",
  url: "https://concrete-sangminlee.github.io/blog/beam/",
  // 08:30 KST on 1 January is still 2025 in UTC; the citation says 2026.
  published: new Date("2025-12-31T23:30:00Z"),
  author: { family: "Lee", given: "Sang Min", korean: "이상민" },
  siteName: "Sang Min Lee’s Blog",
  timeZone: "Asia/Seoul",
};

describe("citation", () => {
  it("escapes BibTeX specials", () => {
    assert.equal(bibtexEscape("a & b_c 50% $x$ {y}"), "a \\& b\\_c 50\\% \\$x\\$ \\{y\\}");
  });

  it("builds a key from the author, the year in Korea time and an ASCII slug", () => {
    assert.equal(citationKey(input), "lee2026beamdeflection");
    assert.equal(citationKey({ ...input, id: "구조-해석" }), "lee2026post");
  });

  it("writes a complete @misc entry", () => {
    const entry = bibtex({ ...input, updated: new Date("2026-02-01T03:00:00Z") });
    assert.match(entry, /^@misc\{lee2026beamdeflection,\n/);
    assert.ok(entry.includes("title = {{단순보 처짐 \\& 50\\% 하중: \\$wL\\textasciicircum{}4\\$ 검증}}"), entry);
    assert.match(entry, /year = \{2026\},\n  month = \{01\},\n  day = \{01\}/);
    assert.match(entry, /howpublished = \{\\url\{https:\/\/concrete-sangminlee\.github\.io\/blog\/beam\/\}\}/);
    assert.match(entry, /note = \{Sang Min Lee’s Blog, updated 2026-02-01\}\n\}$/);
    assert.doesNotMatch(entry, /urldate/, "urldate is the reader's access date");
    assert.match(bibtex(input), /note = \{Sang Min Lee’s Blog\}\n\}$/);
  });

  it("writes a plain reference", () => {
    assert.equal(
      plainCitation(input),
      "이상민 (2026). 단순보 처짐 & 50% 하중: $wL^4$ 검증. Sang Min Lee’s Blog. https://concrete-sangminlee.github.io/blog/beam/",
    );
  });
});
