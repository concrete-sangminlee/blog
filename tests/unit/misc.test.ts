import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { base64ToUtf8, utf8ToBase64 } from "../../src/lib/encoding.ts";
import { formatDateLong, formatDateShort } from "../../src/lib/dates.ts";
import { homeLists } from "../../src/lib/home-lists.ts";
import { getReadingMinutes } from "../../src/lib/reading-time.ts";

describe("encoding", () => {
  it("round-trips Korean, emoji and astral characters", () => {
    const text = "구조공학 🏗️ 𝔼[x] — \u0000 끝";
    assert.equal(base64ToUtf8(utf8ToBase64(text)), text);
  });

  it("matches Node's own UTF-8 Base64 (what GitHub stores)", () => {
    const text = "한글 본문\n둘째 줄";
    assert.equal(utf8ToBase64(text), Buffer.from(text, "utf8").toString("base64"));
    // GitHub wraps base64 at 60 columns; whitespace must be ignored.
    const wrapped = Buffer.from(text, "utf8").toString("base64").replace(/(.{8})/g, "$1\n");
    assert.equal(base64ToUtf8(wrapped), text);
  });

  it("handles large inputs without blowing the call stack", () => {
    const text = "가".repeat(200_000);
    assert.equal(base64ToUtf8(utf8ToBase64(text)), text);
  });

  it("refuses invalid UTF-8 instead of producing mojibake", () => {
    assert.throws(() => base64ToUtf8(Buffer.from([0xff, 0xfe, 0xfd]).toString("base64")));
  });
});

describe("dates", () => {
  it("formats in Asia/Seoul regardless of the machine time zone", () => {
    // 2026-03-01T16:30Z is already March 2nd in Seoul.
    const date = new Date("2026-03-01T16:30:00Z");
    assert.equal(formatDateLong(date), "2026년 3월 2일");
    assert.equal(formatDateShort(date), "2026년 3월 2일");
  });
});

describe("homeLists", () => {
  const posts = (count: number, featured: readonly number[] = []) =>
    Array.from({ length: count }, (_, i) => ({ id: String(i), data: { featured: featured.includes(i) } }));
  const ids = (list: readonly { id: string }[]) => list.map(({ id }) => Number(id));

  it("lists every post of a short blog, and says so", () => {
    const { featured, recent, more } = homeLists(posts(4, [2]));
    assert.deepEqual([ids(featured), ids(recent), more], [[2], [0, 1, 3], false]);
    assert.equal(homeLists(posts(9, [0])).more, false, "1 + 8 posts still fit");
    assert.equal(homeLists([]).more, false);
  });

  it("points to the full list once a post is left out", () => {
    assert.equal(homeLists(posts(9)).more, true);
    assert.equal(homeLists(posts(10, [0])).more, true);
  });

  it("puts a fourth featured post among the recent ones", () => {
    const { featured, recent } = homeLists(posts(6, [0, 1, 3, 5]));
    assert.deepEqual([ids(featured), ids(recent)], [[0, 1, 3], [2, 4, 5]]);
  });
});

describe("getReadingMinutes", () => {
  it("is at least one minute", () => assert.equal(getReadingMinutes(""), 1));

  it("counts Hangul by syllable (~500/min)", () => {
    assert.equal(getReadingMinutes("가".repeat(1000)), 2);
    assert.equal(getReadingMinutes("가".repeat(1001)), 3);
  });

  it("counts other scripts by word (~200/min)", () => {
    assert.equal(getReadingMinutes(Array(400).fill("word").join(" ")), 2);
  });

  it("ignores code, math, MDX imports, tags and URLs", () => {
    const noise = [
      'import Figure from "@/components/mdx/Figure.astro";',
      "```js",
      ...Array(500).fill("const x = 1;"),
      "```",
      "$$\n" + "x + ".repeat(500) + "\n$$",
      "<Figure src='/blog/a.png' alt='a' />",
      "https://example.com/" + "a/".repeat(300),
    ].join("\n");
    // One code block adds a fixed skim cost, not 500 lines of reading.
    assert.equal(getReadingMinutes(noise), 1);
  });

  it("doesn't drop prose between a '<' in a formula and a later '>'", () => {
    const prose = "가".repeat(1800);
    assert.equal(getReadingMinutes(`조건 $\\lambda < \\lambda_p$ 이면\n\n${prose}\n\n> 반대로 $\\lambda > \\lambda_r$ 이면`), 4);
    assert.equal(getReadingMinutes(`a < b 이고\n\n${prose}\n\nc -> d`), 4);
    // Text inside MDX components is still read.
    assert.equal(getReadingMinutes(`<Callout type="note">\n${prose}\n</Callout>`), 4);
  });
});

describe("groupByYear", async () => {
  const { groupByYear } = await import("../../src/lib/archive.ts");
  it("groups by the year in Korea time, keeping order", () => {
    const dates = ["2026-03-01T09:00:00+09:00", "2026-01-01T05:00:00+09:00", "2025-12-31T23:30:00+09:00", "2025-06-01T09:00:00+09:00"];
    const groups = groupByYear(dates, (d) => new Date(d));
    assert.deepEqual(
      groups.map(([year, items]) => [year, items.length]),
      [
        ["2026년", 2],
        ["2025년", 2],
      ],
      "05:00 KST on 1 January is the new year even though UTC still says 31 December",
    );
  });
});
