import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  auditPost,
  hasErrors,
  hasMathSyntax,
  maskCode,
  postIdFromPath,
  postIdProblem,
  slugify,
  toOffsetIsoString,
  type Finding,
} from "../../src/lib/post-rules.ts";
import { serializePost } from "../../src/lib/frontmatter.ts";

const NOW = Date.parse("2026-11-04T00:00:00Z");

function post(body: string, overrides: Record<string, unknown> = {}): string {
  return serializePost(
    {
      title: "테스트용 글 제목",
      description: "감사 규칙을 확인하기 위한 테스트용 설명 문장입니다.",
      pubDate: "2026-05-01T09:00:00+09:00",
      tags: ["테스트"],
      draft: false,
      verified: true,
      featured: false,
      ...(overrides as Record<string, never>),
    },
    body,
  );
}

const LONG_BODY = ["## 하나", "가".repeat(400), "## 둘", "나".repeat(400), "## 셋", "다".repeat(200)].join("\n\n");
const rules = (findings: Finding[]) => findings.map((f) => `${f.severity}:${f.rule}`);

describe("slugify", () => {
  const cases: [string, string][] = [
    ["Hello, World!", "hello-world"],
    ["구조 해석 101", "구조-해석-101"],
    ["'유레카' 순간의 진실", "유레카-순간의-진실"],
    ["  spaces   and__underscores  ", "spaces-and-underscores"],
    ["A -- B", "a-b"],
    ["!!!", ""],
    ["C++와 Rust 비교", "c와-rust-비교"],
  ];
  for (const [input, expected] of cases) {
    it(`${JSON.stringify(input)} -> ${JSON.stringify(expected)}`, () => assert.equal(slugify(input), expected));
  }

  it("normalises decomposed Hangul (NFD from macOS file names)", () => {
    assert.equal(slugify("한글".normalize("NFD")), "한글");
  });
});

describe("toOffsetIsoString", () => {
  it("always includes an explicit UTC offset", () => {
    assert.match(toOffsetIsoString(new Date()), /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
  });

  it("round-trips to the same instant", () => {
    const date = new Date("2026-03-02T00:30:15Z");
    assert.equal(new Date(toOffsetIsoString(date)).valueOf(), date.valueOf());
  });
});

describe("maskCode", () => {
  it("blanks fenced code but keeps line count", () => {
    const body = "a\n```bash\n# not a heading\n```\nb";
    const { prose, unclosedFenceLine } = maskCode(body);
    assert.equal(prose.split("\n").length, 5);
    assert.ok(!prose.includes("not a heading"));
    assert.equal(unclosedFenceLine, null);
  });

  it("blanks inline code and supports ~~~ and longer fences", () => {
    const { prose } = maskCode("use `—` here\n````md\n```\ninner\n```\n````\nafter");
    assert.ok(!prose.includes("—"));
    assert.ok(!prose.includes("inner"));
    assert.ok(prose.includes("after"));
  });

  it("reports an unclosed fence", () => {
    assert.equal(maskCode("x\n```js\ncode").unclosedFenceLine, 1);
  });

  it("treats ```code``` at the start of a line as inline code, not a fence", () => {
    // A backtick fence's info string can't contain a backtick.
    assert.equal(maskCode("```pip install numpy``` 를 실행한다.\n\n다음 문단").unclosedFenceLine, null);
  });

  it("recognises a fence on the list marker's own line", () => {
    for (const body of ["1. ```bash\n   # 주석\n   ```\n2. 다음\n\n## 절", "- ```python\n  # 주석\n  ```\n\n## 절", "> - ~~~\n>   # 주석\n>   ~~~\n\n## 절"]) {
      const { prose, unclosedFenceLine } = maskCode(body);
      assert.equal(unclosedFenceLine, null, body);
      assert.ok(!prose.includes("주석"), body);
      assert.ok(prose.includes("## 절"), body);
    }
  });

  it("blanks comments on one line or several, code inside them included", () => {
    for (const [open, close] of [["<!--", "-->"], ["{/*", "*/}"]] as const) {
      const { prose, unclosedFenceLine } = maskCode(`앞 ${open} 하나 ${close} 뒤\n\n${open}\n# 둘\n\n\`\`\`\n${close}\n\n끝`);
      assert.ok(!/하나|둘/.test(prose), open);
      assert.match(prose, /앞 .* 뒤[^]*끝/);
      assert.equal(prose.split("\n").length, 9);
      assert.equal(unclosedFenceLine, null);
    }
  });

  it("keeps text after a comment mark that is code or never closes", () => {
    assert.ok(maskCode("`<!--` 는 주석이다.\n\n본문 -->").prose.includes("본문"));
    assert.ok(maskCode("여는 <!-- 만 쓴 문단\n\n본문 --> 끝").prose.includes("본문"));
    assert.ok(maskCode("{/* 만 쓴 줄\n\n본문").prose.includes("본문"));
  });
});

describe("hasMathSyntax", () => {
  it("detects inline and display math", () => {
    assert.ok(hasMathSyntax("응력 $\\sigma = E\\varepsilon$ 이다"));
    assert.ok(hasMathSyntax("$$\nx^2\n$$"));
  });
  it("ignores prices, escaped dollars and code", () => {
    assert.ok(!hasMathSyntax("가격은 $5 그리고 $10 이다"));
    assert.ok(!hasMathSyntax("`$x$` 는 코드"));
    assert.ok(!hasMathSyntax("```\n$x$\n```"));
  });
});

describe("auditPost", () => {
  it("passes a well-formed published post", () => {
    const findings = auditPost(post(LONG_BODY), { now: NOW });
    assert.deepEqual(findings, []);
  });

  it("requires verified: true to publish", () => {
    assert.ok(rules(auditPost(post(LONG_BODY, { verified: false }), { now: NOW })).includes("error:verified"));
  });

  it("skips length/section rules for drafts but keeps style rules", () => {
    const findings = rules(auditPost(post("짧은 초안 — 메모", { draft: true, verified: false }), { now: NOW }));
    assert.ok(!findings.includes("error:body-length"));
    assert.ok(!findings.includes("error:sections"));
    assert.ok(findings.includes("error:em-dash"));
  });

  it("reports every em dash with its real line number", () => {
    const source = post(`${LONG_BODY}\n\n첫째 — 줄\n\n둘째 — 줄`);
    const dashes = auditPost(source, { now: NOW }).filter((f) => f.rule === "em-dash");
    const lines = source.split("\n");
    assert.equal(dashes.length, 2);
    for (const finding of dashes) assert.ok(lines[finding.line - 1]?.includes("—"));
  });

  it("does not treat code comments as headings or code as prose", () => {
    const body = `${LONG_BODY}\n\n\`\`\`bash\n# install — deps\n## also a comment\n\`\`\``;
    assert.deepEqual(auditPost(post(body), { now: NOW }), []);
  });

  it("flags a body-level h1, skipped heading levels and the generic 결론 heading", () => {
    const body = `# 두 번째 h1\n\n${LONG_BODY}\n\n#### 깊은 제목\n\n## 결론\n\n끝.`;
    const found = rules(auditPost(post(body), { now: NOW }));
    assert.ok(found.includes("error:h1"));
    assert.ok(found.includes("warning:heading-order"));
    assert.ok(found.includes("error:generic-heading"));
  });

  it("enforces title, description and tag limits", () => {
    const found = rules(
      auditPost(post(LONG_BODY, { title: "짧음", description: "짧은 설명", tags: ["a", "b", "c", "d", "e", "f"] }), {
        now: NOW,
      }),
    );
    assert.ok(found.includes("error:title-length"));
    assert.ok(found.includes("error:description-length"));
    assert.ok(found.includes("error:tags"));
    assert.ok(rules(auditPost(post(LONG_BODY, { tags: ["AI", "ai"] }), { now: NOW })).includes("error:tags"));
  });

  it("validates dates", () => {
    assert.ok(rules(auditPost(post(LONG_BODY, { pubDate: "2027-01-01T00:00:00+09:00" }), { now: NOW })).includes("error:pub-date"));
    assert.ok(rules(auditPost(post(LONG_BODY, { pubDate: "2026-05-01T09:00:00" }), { now: NOW })).includes("warning:pub-date"));
    assert.ok(
      rules(auditPost(post(LONG_BODY, { updatedDate: "2026-04-01T09:00:00+09:00" }), { now: NOW })).includes(
        "error:updated-date",
      ),
    );
  });

  it("catches links that skip the /blog base and images without alt", () => {
    const body = `${LONG_BODY}\n\n[다른 글](/other-post/) ![](/blog/images/a.png) <img src="/images/b.png" alt="b" />\n\n[정상](/blog/ok/) [외부](https://example.com/)`;
    const found = auditPost(post(body), { now: NOW });
    assert.equal(found.filter((f) => f.rule === "base-path").length, 2);
    assert.equal(found.filter((f) => f.rule === "image-alt").length, 1);
  });

  it("warns about math without math: true, and about broad phrases", () => {
    const found = rules(auditPost(post(`${LONG_BODY}\n\n항상 $x^2$ 이다.`), { now: NOW }));
    assert.ok(found.includes("warning:math"));
    assert.ok(found.includes("warning:broad-phrase"));
    assert.ok(!hasErrors(auditPost(post(`${LONG_BODY}\n\n항상 $x^2$ 이다.`), { now: NOW })));
  });

  it("reports unclosed code fences and broken frontmatter", () => {
    assert.ok(rules(auditPost(post(`${LONG_BODY}\n\n\`\`\`js\nopen`), { now: NOW })).includes("error:code-fence"));
    assert.deepEqual(rules(auditPost("no frontmatter")), ["error:frontmatter"]);
  });

  it("reports missing required keys", () => {
    const found = auditPost('---\ntitle: "제목이 있는 글"\n---\n', { now: NOW });
    assert.deepEqual(
      found.filter((f) => f.rule === "required-key").map((f) => f.message),
      ["description", "pubDate", "tags", "draft", "verified", "featured"].map((k) => `frontmatter에 ${k}가 없습니다`),
    );
  });
});

describe("post ids", () => {
  it("matches Astro's glob loader (github-slugger per segment)", () => {
    assert.equal(postIdFromPath("My Post With Spaces.md"), "my-post-with-spaces");
    assert.equal(postIdFromPath("한글 제목_글.v2.mdx"), "한글-제목_글v2");
    assert.equal(postIdFromPath("2026/note.mdx"), "2026/note");
    assert.equal(postIdFromPath("guide/index.md"), "guide");
    assert.equal(postIdFromPath("anything.md", "custom-slug"), "custom-slug");
  });

  it("rejects ids the [slug] route can't serve", () => {
    assert.equal(postIdProblem("structural-analysis-notes"), null);
    assert.match(postIdProblem("2026/note") ?? "", /하위 폴더/);
    for (const id of ["about", "posts", "admin", "og", "images", "404"]) {
      assert.match(postIdProblem(id) ?? "", /이미 쓰고 있습니다/, id);
    }
    assert.match(postIdProblem("") ?? "", /글자가 없습니다/);
  });
});

describe("stray dollar signs", () => {
  const strays = (body: string) =>
    auditPost(post(`${LONG_BODY}\n\n${body}`), { now: NOW }).filter((f) => f.rule === "stray-dollar");

  it("flags two prices in one paragraph (remark-math would eat them)", () => {
    assert.equal(strays("GPU 대여비는 시간당 $2에서 $3 정도다.").length, 1);
    assert.equal(strays("입력은 $3,\n출력은 $15이다.").length, 1, "soft line breaks stay in the paragraph");
  });

  it("accepts math, escaped dollars and lone prices", () => {
    assert.deepEqual(strays("응력 $\\sigma$ 와 변형률 $\\varepsilon$ 의 관계"), []);
    assert.deepEqual(strays("시간당 \\$2에서 \\$3 정도다."), []);
    assert.deepEqual(strays("가격은 $5 이다.\n\n다른 문단은 $7 이다."), []);
    assert.deepEqual(strays("```bash\necho $HOME $PATH\n```"), []);
  });
});

describe("stray dollar signs: contexts remark-math treats separately", () => {
  const strays = (body: string) =>
    auditPost(post(`${LONG_BODY}\n\n${body}`), { now: NOW }).filter((f) => f.rule === "stray-dollar");

  it("does not flag prices in separate list items or table cells", () => {
    assert.deepEqual(strays("- 사과 $5\n- 배 $10"), []);
    assert.deepEqual(strays("1. 사과 $5\n2. 배 $10"), []);
    assert.deepEqual(strays("| 품목 | 가격 |\n| --- | --- |\n| 사과 | $5 |\n| 배 | $10 |"), []);
  });

  it("ignores code in blockquotes, nested lists and indented blocks", () => {
    assert.deepEqual(strays("> ```bash\n> echo $HOME $PATH\n> ```"), []);
    assert.deepEqual(strays("1. 환경 변수를 확인한다.\n\n    ```bash\n    echo $HOME $PATH\n    ```"), []);
    assert.deepEqual(strays("코드:\n\n    echo $HOME $PATH\n"), []);
  });

  it("ignores link targets and HTML comments", () => {
    assert.deepEqual(strays("[검색](https://x.com/?a=$1&b=$2)"), []);
    assert.deepEqual(strays("<!-- TODO $5 and $10 -->"), []);
  });

  it("still flags two prices inside one list item or one cell", () => {
    assert.equal(strays("- 시간당 $2에서 $3").length, 1);
    assert.equal(strays("| 요금 |\n| --- |\n| $2에서 $3 |").length, 1);
  });

  it("does not flag an em dash inside a fenced block under a list item", () => {
    const found = auditPost(post(`${LONG_BODY}\n\n- 항목\n\n    \`\`\`\n    a — b\n    \`\`\``), { now: NOW });
    assert.ok(!found.some((f) => f.rule === "em-dash"));
  });
});

describe("dates are read as UTC when they carry no offset, as Astro does", () => {
  it("gives the same verdict whatever the machine's time zone", () => {
    // 2026-11-04T00:00Z is NOW; "2026-11-04 08:30" is UTC to Astro: future.
    for (const pubDate of ["2026-11-04 08:30", "2026-11-04T08:30"]) {
      const found = auditPost(post(LONG_BODY, { pubDate }), { now: NOW }).map((f) => `${f.severity}:${f.rule}`);
      assert.ok(found.includes("error:pub-date"), pubDate);
      assert.ok(found.includes("warning:pub-date"), `${pubDate} warns about the missing offset`);
    }
    assert.deepEqual(auditPost(post(LONG_BODY, { pubDate: "2026-11-03" }), { now: NOW }), []);
  });
});

describe("dates that don't exist", () => {
  it("rejects them instead of rolling into the next month", () => {
    const found = (overrides: Record<string, unknown>) => auditPost(post(LONG_BODY, overrides), { now: NOW }).map((f) => `${f.severity}:${f.rule}`);
    assert.deepEqual(found({ pubDate: "2026-02-30" }), ["error:pub-date"]);
    assert.deepEqual(found({ pubDate: "2026-02-30T09:00:00+09:00" }), ["error:pub-date"]);
    assert.deepEqual(found({ updatedDate: "2026-06-31T09:00:00+09:00" }), ["error:updated-date"]);
    assert.deepEqual(found({ pubDate: "2024-02-29T09:00:00+09:00" }), []);
  });
});

describe("cover image address", () => {
  it("must be a full address or start with the base; a draft gets a warning", () => {
    const found = (url: string, more: Record<string, unknown> = {}) =>
      auditPost(post(LONG_BODY, { image: { url, alt: "보" }, ...more }), { now: NOW }).map((f) => `${f.severity}:${f.rule}`);
    assert.deepEqual(found("images/beam.png"), ["error:image"]);
    assert.deepEqual(found("images/beam.png", { draft: true }), ["warning:image"]);
    for (const url of ["/blog/images/beam.png", "https://example.com/beam.png"]) assert.deepEqual(found(url), [], url);
  });
});

describe("comments and indented headings", () => {
  it("ignores headings and em dashes in comments", () => {
    const body = `${LONG_BODY}\n\n<!--\n# 메모 — 나중에\n-->\n\n본문 <!-- 하나 — 둘 --> 끝`;
    assert.deepEqual(auditPost(post(body), { now: NOW }), []);
  });

  it("counts headings indented by up to three spaces", () => {
    assert.deepEqual(auditPost(post(LONG_BODY.replace("## 셋", "   ## 셋")), { now: NOW }), []);
    assert.deepEqual(rules(auditPost(post(`${LONG_BODY}\n\n # 큰 제목`), { now: NOW })), ["error:h1"]);
  });
});

describe("frontmatter types the schema enforces", () => {
  const rulesOf = (overrides: Record<string, unknown>) =>
    auditPost(post(LONG_BODY, overrides), { now: NOW }).map((f) => `${f.severity}:${f.rule}`);

  it("rejects non-boolean flags and non-text titles", () => {
    assert.ok(rulesOf({ draft: "false" }).includes("error:type"));
    assert.ok(rulesOf({ draft: "false", verified: false }).includes("error:verified"), "string draft is still gated");
    assert.ok(rulesOf({ featured: "yes" }).includes("error:type"));
    assert.ok(rulesOf({ title: 20261104 }).includes("error:type"));
  });

  it("requires string tags (YAML reads [2026] as a number) and a URL-safe slug", () => {
    assert.ok(rulesOf({ tags: [2026, "회고"] }).includes("error:tags"));
    assert.ok(!rulesOf({ tags: ["2026", "회고"] }).includes("error:tags"));
    assert.ok(rulesOf({ slug: "C# Tips & Tricks" }).includes("error:slug"));
    assert.ok(!rulesOf({ slug: "csharp-tips" }).includes("error:slug"));
    assert.ok(!rulesOf({ slug: "구조-해석" }).includes("error:slug"));
  });

  it("requires image url and alt, with the site base", () => {
    assert.ok(rulesOf({ image: { url: "/blog/images/a.webp", alt: "" } }).includes("error:image"));
    assert.ok(rulesOf({ image: { url: "/images/a.webp", alt: "그림" } }).includes("error:base-path"));
    assert.ok(!rulesOf({ image: { url: "/blog/images/a.webp", alt: "그림" } }).some((r) => r.startsWith("error")));
  });
});
