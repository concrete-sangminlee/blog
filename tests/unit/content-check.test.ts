import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkContent, inspectContent } from "../../src/lib/content-check.ts";
import { RANGES } from "./ranges.ts";

const rules = async (body: string, mdx = false) => (await checkContent(body, { mdx })).map((f) => `${f.severity}:${f.rule}`);

describe("checkContent: MDX", () => {
  it("accepts what the blog's MDX pipeline accepts", async () => {
    for (const body of [
      "수식 $\\frac{a}{b}$ 와 **굵게**",
      '<Callout type="tip">\n본문\n</Callout>',
      "{/* 메모 */}",
      "줄<br />바꿈",
      '<Figure src="/blog/images/a.png" alt="그림" caption="그림 1" />',
      "집합 \\{1, 2\\} 과 `{x}`",
    ]) {
      assert.deepEqual(await checkContent(body, { mdx: true }), [], body);
    }
  });

  it("reports Markdown habits MDX rejects, with the line", async () => {
    for (const body of ["<!-- 메모 -->", "줄<br>바꿈", "<https://example.com>", "a<b", "{a: 1}"]) {
      const [finding] = await checkContent(`첫 줄\n\n${body}\n`, { mdx: true, lineOffset: 10 });
      assert.equal(finding?.rule, "mdx-syntax", body);
      assert.equal(finding?.line, 13, body);
    }
  });

  it("rejects {…} that would run as JavaScript", async () => {
    for (const body of ["집합 {1, 2, 3} 의 원소", "빈 중괄호 {} 는", "집합 표기 {x} 는", "## 집합 S = {a, b}"]) {
      assert.deepEqual(await rules(body, true), ["error:mdx-expression"], body);
    }
  });

  it("rejects unknown components and bad Callout/Figure props", async () => {
    assert.deepEqual(await rules('<CallOut type="warning">\n본문\n</CallOut>', true), ["error:mdx-component"]);
    assert.deepEqual(await rules('<Callout type="info">\n본문\n</Callout>', true), ["error:mdx-component"]);
    assert.deepEqual(await rules('<Figure src="/blog/a.png" caption="alt가 없다" />', true), ["error:image-alt"]);
    assert.deepEqual(await rules('<Figure alt="그림" />', true), ["error:mdx-component"]);
  });
});

describe("checkContent: TeX", () => {
  it("reports formulas KaTeX can't render, with file lines", async () => {
    const findings = await checkContent("문단\n\n인라인 $\\frac{a}{b$ 오타.\n\n$$\nE = mc^2 \\label{eq:energy}\n$$\n", { lineOffset: 9 });
    assert.deepEqual(
      findings.map((f) => [f.rule, f.line]),
      [
        ["tex", 12],
        ["tex", 14],
      ],
    );
  });

  it("accepts the display math the posts use", async () => {
    const body = "$$\n\\begin{aligned} a &= b \\\\ c &= d \\end{aligned} \\tag{1}\n$$\n\n$$\nK = \\begin{bmatrix} 1 & 0 \\\\ 0 & 1 \\end{bmatrix}\n$$\n\n$$\nf(x) = \\begin{cases} 1 & x > 0 \\\\ 0 & \\text{그 외} \\end{cases}\n$$";
    assert.deepEqual(await checkContent(body), []);
  });
});

describe("checkContent: what readers would see literally", () => {
  it("parses CJK-friendly emphasis like the build, so these are clean", async () => {
    for (const body of ["**중요(important)**는 괄호로 끝난다.", "**“인용”**이라고 한다.", "값은 **12.5%**이다.", "~~취소(strike)~~는 어떤가.", "**`code`**를 쓴다."]) {
      assert.deepEqual(await checkContent(body), [], body);
    }
  });

  it("has nothing to say about ranges written with ~", async () => {
    for (const mdx of [false, true]) {
      for (const body of RANGES) assert.deepEqual(await checkContent(body, { mdx }), [], body);
    }
  });

  it("warns about markers that still don't close, but not escaped ones", async () => {
    assert.deepEqual(await rules("__밑줄식 굵게__는 안 된다. 그리고 **열기만"), ["warning:literal-markup"]);
    assert.deepEqual(await rules("2\\*\\*3 은 8 이다."), []);
  });

  it("rejects an image whose path has spaces, and flags undefined footnotes", async () => {
    assert.deepEqual(await rules("![스크린샷](/blog/images/스크린샷 2026-11-04 오후 3.12.45.png)"), ["error:literal-markup"]);
    assert.deepEqual(await rules("본문[^missing] 이다."), ["warning:literal-markup"]);
    assert.deepEqual(await rules("본문[^1] 이다.\n\n[^1]: 각주"), []);
  });

  it("catches bare URLs that swallow a Korean particle", async () => {
    assert.deepEqual(await rules("자세한 내용은 https://docs.astro.build를 참고한다."), ["error:bare-url"]);
    assert.deepEqual(await rules("공식 저장소(https://github.com/withastro/astro)에서 확인한다."), ["error:bare-url"]);
    assert.deepEqual(await rules("www.example.com에서도 볼 수 있다."), ["error:bare-url"]);
    assert.deepEqual(await rules("주소는 https://example.com/docs/guide입니다."), ["warning:bare-url"]);
    assert.deepEqual(await rules("https://ko.wikipedia.org/wiki/좌굴 그리고 [문서](https://example.com)를 본다."), ["warning:bare-url"]);
    assert.deepEqual(await rules("자세한 내용은 https://docs.astro.build 를 참고한다. someone@example.com으로 보낸다."), []);
  });

  it("catches setext h1 headings and reference links outside the base", async () => {
    assert.deepEqual(await rules("제목\n===\n"), ["error:h1"]);
    assert.deepEqual(await rules("[목록][l]\n\n[l]: /posts/"), ["error:base-path"]);
    assert.deepEqual(await rules("[목록][l]\n\n[l]: /blog/posts/"), []);
    assert.deepEqual(await rules('<img src="/blog/images/a.png" width="300" height="200">'), ["error:image-alt"]);
  });
});

describe("checkContent: active HTML (posts share an origin with the admin)", () => {
  it("rejects script, handlers, javascript: URLs and same-site frames", async () => {
    assert.deepEqual(await rules("<script>alert(1)</script>"), ["error:active-html"]);
    assert.deepEqual(await rules('<img src="x" alt="a" onerror="alert(1)">'), ["error:active-html", "error:relative-url"]);
    assert.deepEqual(await rules("[클릭](javascript:alert(1))"), ["error:active-html"]);
    assert.deepEqual(await rules('<iframe src="/blog/admin/"></iframe>'), ["error:active-html"]);
    assert.deepEqual(await rules("<script>{`alert(1)`}</script>", true), ["error:active-html", "error:mdx-expression"]);
    assert.deepEqual(await rules('<button onClick={() => 1}>x</button>', true), ["error:active-html"]);
  });

  it("allows ordinary embeds and markup", async () => {
    assert.deepEqual(await rules('<iframe src="https://www.youtube-nocookie.com/embed/x" title="영상"></iframe>'), []);
    assert.deepEqual(await rules("<details>\n<summary>더 보기</summary>\n\n본문\n\n</details>"), []);
    assert.deepEqual(await rules("<kbd>Ctrl</kbd> + <kbd>C</kbd>"), []);
  });
});

describe("checkContent: numbered equations and figures", () => {
  it("accepts links to numbers the post has", async () => {
    assert.deepEqual(await rules("$$\nx \\tag{1}\n$$\n\n[식 (1)](#eq-1)을 보라"), []);
    assert.deepEqual(await rules('<Figure src="/blog/a.png" alt="a" caption="그림 2. 처짐" />\n\n[그림 2](#fig-2)', true), []);
    assert.deepEqual(await rules('<div id="eq-a">x</div>\n\n[식](#eq-a)'), []);
  });

  it("flags dangling links and numbers used twice", async () => {
    assert.deepEqual(await rules("[식 (2)](#eq-2)"), ["error:anchor"]);
    assert.deepEqual(await rules("[그림 1](#fig-1)", true), ["error:anchor"]);
    assert.deepEqual(await rules("$$\nx \\tag{1}\n$$\n\n$$\ny \\tag{1}\n$$"), ["error:anchor"]);
  });

  it("doesn't guess ids for tags written in TeX", async () => {
    assert.deepEqual(await rules("$$\nx \\tag{$\\ast$}\n$$\n\n[식](#eq-whatever)"), []);
  });
});

describe("checkContent: active HTML that hides from a text search", () => {
  const code = "document.title='x'";

  it("reads .md HTML as a browser does", async () => {
    for (const body of [
      `[글][x]\n\n[x]: javascript:void(${code})`,
      '<iframe title="t" srcdoc="&lt;script&gt;1&lt;/script&gt;"></iframe>',
      `<img alt="a > b" src="https://example.com/x.png" onerror="${code}">`,
      `<a href="java&#115;cript:void(${code})">글</a>`,
      `<a href="java\tscript:void(${code})">글</a>`,
      '<svg><a xlink:href="javascript:1"><text>a</text></a></svg>',
      '<template shadowrootmode="open"><b onclick="1">a</b></template>',
      '<svg><a><animate attributeName="href" to="javascript:1"></animate><text>a</text></a></svg>',
    ]) {
      assert.deepEqual(await rules(body), ["error:active-html"], body);
    }
  });

  it("checks {…} values, spreads and raw-HTML props in .mdx", async () => {
    for (const body of [
      '<iframe title="t" srcdoc="<script>1</script>"></iframe>',
      `<a href={"javascript:void(${code})"}>글</a>`,
      '<a href={"java" + "script:1"}>글</a>',
      '<img alt="a" src="https://example.com/x.png" {...{onerror: "1"}} />',
      '<div set:html="<img>" />',
      '<iframe title="t" src={"/blog/admin/"}></iframe>',
    ]) {
      assert.deepEqual(await rules(body, true), ["error:active-html"], body);
    }
  });

  it("rejects frames of this site however the address is written", async () => {
    for (const mdx of [false, true]) {
      for (const src of ["https://concrete-sangminlee.github.io/blog/admin/", "https:/blog/admin/", "http://example.com/"]) {
        assert.ok((await rules(`<iframe src="${src}"></iframe>`, mdx)).includes("error:active-html"), src);
      }
    }
    assert.deepEqual(await rules('<iframe src="https://a.com/"></iframe><iframe src="/blog/admin/"></iframe>'), ["error:active-html"]);
  });

  it("leaves harmless lookalikes alone", async () => {
    assert.deepEqual(await rules("![그림][i]\n\n[i]: <data:image/png;base64,AA==>"), []);
    assert.deepEqual(await rules('<span title="javascript: 이야기">스코프</span>'), []);
    for (const body of [
      '<Callout title="JavaScript: 클로저">\n본문\n</Callout>',
      '<iframe title="t" style={{border: 0}} src={"https://www.youtube.com/embed/x"}></iframe>',
      '<img src="https://example.com/a.png" alt="보" width={600} />',
    ]) {
      assert.deepEqual(await rules(body, true), [], body);
    }
  });
});

describe("checkContent: what stops the build", () => {
  it("rejects import/export lines in .mdx, but not in code or .md", async () => {
    for (const line of ['import numpy from "numpy"', "export const a = 1"]) {
      assert.deepEqual(await rules(line, true), ["error:mdx-expression"]);
      assert.deepEqual(await rules(`\`\`\`js\n${line}\n\`\`\``, true), []);
      assert.deepEqual(await rules(line), []);
    }
  });

  it("rejects {…} attributes that read a variable the post can't have", async () => {
    assert.deepEqual(await rules('<Figure src={img} alt="보" />', true), ["error:mdx-expression"]);
    assert.deepEqual(await rules('<Figure src="/blog/og/index.png" alt="보" width={600 * 2} height={630} />', true), []);
  });

  it("rejects relative Markdown images, in drafts too", async () => {
    for (const src of ["beam.png", "./beam.png", "images/beam.png"]) {
      assert.deepEqual((await checkContent(`![보](${src})`, { draft: true })).map((f) => `${f.severity}:${f.rule}`), ["error:relative-url"], src);
    }
    assert.deepEqual(await rules("![보](/blog/images/100%.png)"), ["error:image-url"]);
    assert.deepEqual(await rules("![보](/blog/images/a.png) ![보](https://example.com/a.png) ![보](</blog/images/한글 이름.png>)"), []);
  });

  it("checks ```math fences, which the build draws as formulas", async () => {
    assert.deepEqual(await rules("```math\n\\frac{a\n```"), ["error:tex"]);
    assert.deepEqual(await rules("```math\nx \\tag{9}\n```\n\n[식](#eq-9)"), []);
  });
});

describe("checkContent: content that would silently disappear", () => {
  it("reports TeX on the opening $$ line", async () => {
    for (const body of ["$$ a = b\n+ c\n$$", "$$a = b\n$$"]) assert.deepEqual(await rules(body), ["error:tex"], body);
    for (const body of ["$$\na\n$$", "$$E = mc^2$$"]) assert.deepEqual(await rules(body), [], body);
  });

  it("reports | inside a table's math", async () => {
    const table = (row: string) => `| 기호 | 뜻 | 비고 |\n|---|---|---|\n${row}`;
    for (const row of ["| $|x|$ | 절댓값 |", "| $a$ | $P(A|B)$ |", "$|x|$ | 뜻"]) {
      const [finding, ...rest] = await checkContent(table(row));
      assert.equal(`${finding?.severity}:${finding?.rule}:${finding?.line}`, "error:table-math:3", row);
      assert.deepEqual(rest, []);
    }
    for (const row of ["| $a$ | $b$ | c |", "| 보 | $5 | $6 |", "|$5|$6|", "| $P(A\\|B)$ | a |", "| $\\lvert x \\rvert$ | $P(A \\mid B)$ |"]) {
      assert.deepEqual(await rules(table(row)), [], row);
    }
  });
});

describe("checkContent: tables", () => {
  const table = (row: string, header = "| 항목 | 값 |") => `${header}\n|---|---|\n${row}`;

  it("doesn't take currency signs in two cells for a formula", async () => {
    assert.deepEqual(await rules(table("| 5 | 3 |", "| 비용($) | 절감($) |")), []);
    for (const row of ["| 가격(US$) | 가격(A$) |", "| $5 | 3$ |", "| $1,200 | 1,300$ |", "| 원/$ | 엔/$ |", "| $5/m² | 총 7$ |"]) {
      assert.deepEqual(await rules(table(row)), [], row);
    }
  });

  it("finds a formula with | next to text, spaces or \\text", async () => {
    for (const row of ["| 최대 $|M|$ |", "| $P(A | B)$ |", "| $\\text{최대}|M|$ |", "| ($|x|$) |"]) {
      assert.deepEqual(await rules(table(row)), ["error:table-math"], row);
    }
  });

  it("reports cells the page would drop and tables that aren't tables", async () => {
    assert.deepEqual(await rules(table("| `a|b` | 또는 |")), ["error:table-cells"]);
    assert.deepEqual(await rules(table("| 하나 | 둘 | |\n| `a\\|b` | 또는 |\n| 하나 |")), []);
    assert.deepEqual(await rules(table("| 1 | 2 |", "| $|V|$ | 뜻 |")), ["error:table-cells"]);
    assert.deepEqual((await checkContent(table("| 1 | 2 | 3 |"), { draft: true })).map((f) => f.severity), ["warning"]);
  });
});

describe("checkContent: links and images check:dist would reject", () => {
  it("knows the ids headings get", async () => {
    for (const mdx of [false, true]) {
      for (const [heading, id] of [
        ["## 결과 비교", "결과-비교"],
        ["## 같은 제목\n\n## 같은 제목", "같은-제목-1"],
        ["## 강성 $K$ 와 H<sub>2</sub>O", "강성-k-와-h2o"],
        ["## `solve()` 사용법: 정리", "solve-사용법-정리"],
        ["제목 밑줄\n---", "제목-밑줄"],
        ["## 1~3층과 4~6층", "13층과-46층"],
        ["<details>\n\n### 안쪽 절\n\n</details>", "안쪽-절"],
      ] as const) {
        assert.deepEqual(await rules(`${heading}\n\n[절](#${id})`, mdx), [], heading);
      }
    }
  });

  it("reports links to a section the post doesn't have", async () => {
    assert.deepEqual(await rules("[없는 절](#없는-절)"), ["error:anchor"]);
    assert.deepEqual(await rules("[맨 위](#) [댓글](#comments) 본문[^a]\n\n[^a]: 각주"), []);
    const [finding] = await checkContent("## Beam Theory\n\n[절](#Beam-Theory)");
    assert.match(finding?.message ?? "", /#beam-theory로 고치세요/);
  });

  it("reports addresses that don't lead to a page", async () => {
    for (const [url, rule] of [
      ["/blog", "trailing-slash"],
      ["/blog/posts", "trailing-slash"],
      ["https://concrete-sangminlee.github.io/blog/posts", "trailing-slash"],
      ["docs.astro.build", "relative-url"],
      ["./other/", "relative-url"],
      ["https://", "url"],
    ] as const) {
      assert.deepEqual(await rules(`[글](${url})`), [`error:${rule}`], url);
    }
    assert.deepEqual(await rules('<a href="/blog/posts">글</a>'), ["error:trailing-slash"]);
    for (const url of ["/blog/", "../about/", "/blog/files/a.pdf", "mailto:a@example.com", "https://concrete-sangminlee.github.io/"]) {
      assert.deepEqual(await rules(`[글](${url})`), [], url);
    }
  });

  it("requires both sizes on an <img> of a local image", async () => {
    for (const mdx of [false, true]) {
      assert.deepEqual(await rules('<img src="/blog/images/a.png" alt="보" />', mdx), ["error:image-size"]);
      assert.deepEqual(await rules('<img src="/blog/images/a.png" alt="보" width="400" />', mdx), ["error:image-size"]);
      assert.deepEqual(await rules('<img src="/blog/images/a.png" alt="보" width="400" height="300" />', mdx), []);
      assert.deepEqual(await rules('<img src="https://example.com/a.png" alt="보" />', mdx), []);
    }
    assert.deepEqual(await rules('<img src="/blog/images/a.png" alt="보" width={400} height={300} />', true), []);
  });

  it("reports ids used twice, by the post or by the page around it", async () => {
    assert.deepEqual(await rules("## Comments"), ["error:anchor"]);
    assert.deepEqual(await rules('## 결과\n\n<div id="결과">a</div>'), ["error:anchor"]);
  });

  it("finds every way to write a second h1", async () => {
    for (const body of ["<h1>제목</h1>", "> # 제목", "- # 제목", "#"]) assert.deepEqual(await rules(body), ["error:h1"], body);
  });

  it("only warns in a draft, which isn't built", async () => {
    const body = '[절](#나중에-쓸-절) [글](/blog/posts)\n\n<img src="/blog/images/a.png" alt="보">';
    const found = await checkContent(body, { draft: true });
    assert.deepEqual(found.map((f) => `${f.severity}:${f.rule}`).sort(), ["warning:anchor", "warning:image-size", "warning:trailing-slash"]);
  });

  it("lets a draft keep every link except the image address that breaks its build", async () => {
    const body = '[글](나중에) [다른](https://concrete-sangminlee.github.io/x/)\n\n<img src="a.png" alt="보">\n\n![보](b.png)';
    const found = await checkContent(body, { draft: true });
    assert.deepEqual(found.map((f) => `${f.severity}:${f.line}`), ["warning:1", "warning:1", "warning:3", "error:5"]);
  });

  it("doesn't count an id on a component, which the page never gets", async () => {
    assert.deepEqual(await rules('<Figure id="beam" src="/blog/og/index.png" alt="보" />\n\n[보](#beam)', true), ["error:anchor"]);
  });

  it("gives no id list when some ids can't be known", async () => {
    assert.equal((await inspectContent("$$\nx \\tag{$\\ast$}\n$$")).ids, null);
    assert.equal((await inspectContent("a {", { mdx: true })).ids, null);
  });

  it("lists links to other pages and the post's own ids", async () => {
    const report = await inspectContent("## 절\n\n[글](/blog/한글-글/#결과) ![그림](/blog/images/a.png) [외부](https://example.com/)", { lineOffset: 5 });
    assert.deepEqual(report.links.map(({ path, line }) => [path, line]), [["한글-글/", 8], ["images/a.png", 8]]);
    assert.deepEqual([...(report.ids ?? [])], ["절"]);
  });
});

describe("checkContent: number links", () => {
  it("reads captions and tags the way the build does", async () => {
    for (const caption of ['{"그림 1. 처짐"}', "{`그림 1. 처짐`}"]) {
      assert.deepEqual(await rules(`<Figure src="/blog/og/index.png" alt="a" caption=${caption} />\n\n[그림 1](#fig-1)`, true), []);
    }
    for (const tag of ["3.1--2", "3.1–2"]) {
      assert.deepEqual(await rules(`$$\nx \\tag{${tag}}\n$$\n\n[식](#eq-3.1-2)`), []);
      assert.deepEqual(await rules(`$$\nx \\tag{${tag}}\n$$\n\n[식](#eq-3.1)`), ["error:anchor"]);
    }
  });
});

describe("checkContent: numbered tables", () => {
  const table = "| a | b |\n| --- | --- |\n| 1 | 2 |";

  it("accepts a link to a table's number, however its caption is written", async () => {
    for (const mdx of [true, false]) {
      for (const caption of ["표 2. 물성\n", "**표 2.** 물성\n\n", "표 2: 물성\n\n"]) {
        assert.deepEqual(await rules(`${caption}${table}\n\n[표 2](#tbl-2)`, mdx), [], `${caption} in ${mdx ? ".mdx" : ".md"}`);
        assert.ok((await inspectContent(`${caption}${table}`, { mdx })).ids?.has("tbl-2"));
      }
    }
  });

  it("reads past HTML around the number, as the build does", async () => {
    assert.deepEqual(await rules(`<b>표 2.</b> 물성\n\n${table}\n\n[표 2](#tbl-2)`, false), []);
  });

  it("reports a number used twice, and a link to one that isn't there", async () => {
    const twice = await checkContent(`표 1. 가\n\n${table}\n\n표 1. 나\n\n${table}`);
    assert.deepEqual(twice.map((f) => `${f.severity}:${f.rule}:${f.line}`), ["error:anchor:9"]);
    assert.match(twice[0]?.message ?? "", /표 번호 1 #tbl-1가 두 번/);
    const [missing] = await checkContent(`표 1에서 보듯\n\n${table}\n\n[표 1](#tbl-1)`);
    assert.match(missing?.message ?? "", /표 바로 윗줄에 "표 N\. 설명" 문단이 있어야 합니다/);
  });
});

describe("stray dollar signs", () => {
  const strays = async (body: string) =>
    (await checkContent(body)).filter((f) => f.rule === "stray-dollar");

  it("flags two prices in one paragraph (remark-math would eat them)", async () => {
    assert.equal((await strays("GPU 대여비는 시간당 $2에서 $3 정도다.")).length, 1);
    assert.equal((await strays("입력은 $3,\n출력은 $15이다.")).length, 1, "soft line breaks stay in the paragraph");
  });

  it("accepts math, escaped dollars and lone prices", async () => {
    assert.deepEqual(await strays("응력 $\\sigma$ 와 변형률 $\\varepsilon$ 의 관계"), []);
    assert.deepEqual(await strays("시간당 \\$2에서 \\$3 정도다."), []);
    assert.deepEqual(await strays("가격은 $5 이다.\n\n다른 문단은 $7 이다."), []);
    assert.deepEqual(await strays("```bash\necho $HOME $PATH\n```"), []);
  });
});

describe("stray dollar signs: contexts remark-math treats separately", () => {
  const strays = async (body: string) =>
    (await checkContent(body)).filter((f) => f.rule === "stray-dollar");

  it("does not flag prices in separate list items or table cells", async () => {
    assert.deepEqual(await strays("- 사과 $5\n- 배 $10"), []);
    assert.deepEqual(await strays("1. 사과 $5\n2. 배 $10"), []);
    assert.deepEqual(await strays("| 품목 | 가격 |\n| --- | --- |\n| 사과 | $5 |\n| 배 | $10 |"), []);
  });

  it("ignores code in blockquotes, nested lists and indented blocks", async () => {
    assert.deepEqual(await strays("> ```bash\n> echo $HOME $PATH\n> ```"), []);
    assert.deepEqual(await strays("1. 환경 변수를 확인한다.\n\n    ```bash\n    echo $HOME $PATH\n    ```"), []);
    assert.deepEqual(await strays("코드:\n\n    echo $HOME $PATH\n"), []);
  });

  it("ignores link targets and HTML comments", async () => {
    assert.deepEqual(await strays("[검색](https://x.com/?a=$1&b=$2)"), []);
    assert.deepEqual(await strays("<!-- TODO $5 and $10 -->"), []);
  });

  it("still flags two prices inside one list item or one cell", async () => {
    assert.equal((await strays("- 시간당 $2에서 $3")).length, 1);
    assert.equal((await strays("| 요금 |\n| --- |\n| $2에서 $3 |")).length, 1);
  });
});

describe("stray dollar signs: read from the parsed post", () => {
  const strays = async (body: string, mdx = false) => (await rules(body, mdx)).filter((rule) => rule.endsWith("stray-dollar"));

  it("flags a price that swallows the text up to the next formula", async () => {
    for (const body of ["추론 비용은 100만 토큰에 $5이고, 이때 배치 크기는 $n$이다.", "비용($)과 수식 $x$를 같이 쓴다.", "- 온도 $T$, 가격 ($/kWh)과 $P$", "값은 $3~$15 사이다.", "## 비용 $2에서 $3"]) {
      assert.deepEqual(await strays(body), ["error:stray-dollar"], body);
    }
  });

  it("accepts a TeX symbol before a number, and a price after a formula", async () => {
    for (const body of ["주철근은 $\\phi$25, 띠철근은 $\\phi$10을 썼다.", "오차는 $\\pm$5 mm, $\\approx$3배", "배치 $n$은 $5이다.", "$변위 = x$ 와 $y$", "$$E = mc^2$$ 와 $x$"]) {
      assert.deepEqual(await strays(body), [], body);
    }
  });

  it("leaves dollars alone where math is never parsed", async () => {
    assert.deepEqual(await strays("<table><tr><td>$3</td><td>$15</td></tr></table>"), []);
    assert.deepEqual(await strays('<Figure src="/blog/a.png" alt="비용" caption="그림 1. 비용 ($3에서 $15)" />', true), []);
    assert.deepEqual(await rules('<Callout title="비용 $3 vs $15">\n본문\n</Callout>', true), []);
  });

  it("warns that a caption or title doesn't draw math", async () => {
    assert.deepEqual(await rules('<Figure src="/blog/a.png" alt="보" caption="그림 1. $E$와 $I$" />', true), ["warning:literal-markup"]);
    assert.deepEqual(await rules('<Callout title="$E$란">\n본문\n</Callout>', true), ["warning:literal-markup"]);
  });
});

describe("checkContent: ways around the active HTML check", () => {
  const LIVE = "&lt;svg onload=alert(1)&gt;";

  it("rejects elements whose text a browser reads as markup (.md)", async () => {
    for (const name of ["style", "xmp", "noembed", "noframes", "textarea", "title"]) {
      assert.deepEqual(await rules(`본문 <${name}>&lt;/${name}&gt;${LIVE}</${name}> 끝`), ["error:active-html"], name);
    }
    for (const body of [
      `<iframe title="t" src="https://a.com/">&lt;/iframe&gt;${LIVE}</iframe>`,
      '<div><noscript><span title="</noscript><svg onload=alert(1)>">x</span></noscript></div>',
    ]) {
      assert.deepEqual(await rules(body), ["error:active-html"], body);
    }
    assert.deepEqual(await rules('<iframe title="t" src="https://www.youtube.com/embed/x"></iframe>'), []);
  });

  it("rejects them in .mdx, and attributes written twice", async () => {
    for (const body of [
      '<svg><p></p><title><a id="</title><svg onload=alert(1)>">x</a></title></svg>',
      "<noscript>글</noscript>",
      '<a href="https://a.com/" HREF="javascript:alert(1)">글</a>',
    ]) {
      const found = await rules(body, true);
      assert.ok(found.length > 0 && found.every((rule) => rule === "error:active-html"), `${body}: ${found}`);
    }
  });

  it("rejects javascript: anywhere in an animation's values", async () => {
    const body = '<svg><a><animate attributeName="href" values="#a;javascript:alert(1)" /></a></svg>';
    for (const mdx of [false, true]) assert.deepEqual(await rules(body, mdx), ["error:active-html"]);
  });

  it("rejects a children attribute, which Astro draws as live tags", async () => {
    const image = '{"astro:jsx":true,type:"img",props:{src:"/blog/og/index.png",alt:"a",width:1200,height:630,onload:"alert(1)"}}';
    for (const body of [
      '<div children={{"astro:jsx":true,type:"script",props:{children:"alert(1)"}}} />',
      `<div children={${image}} />`,
      `<div children={[${image}]} />`,
      `글 <span children={${image}} /> 끝`,
      `<Callout children={${image}} />`,
      '<div children="글" />',
    ]) {
      assert.deepEqual(await rules(body, true), ["error:active-html"], body);
    }
  });

  it("takes objects and arrays only as a style", async () => {
    for (const body of ['<Figure src="/blog/og/index.png" alt="a" caption={{a: 1}} />', '<div title={["a", "b"]}>글</div>', "<div tabIndex={-[1]}>글</div>"]) {
      assert.deepEqual(await rules(body, true), ["error:mdx-expression"], body);
    }
    for (const body of ['<div style={{margin: ["1px", 0]}}>글</div>', '<Figure src="/blog/og/index.png" alt={`가`} width={600 * 2} height={630} />', "<details open={true}>글</details>"]) {
      assert.deepEqual(await rules(body, true), [], body);
    }
  });

  it("rejects code hidden between comments or in attribute values", async () => {
    for (const body of [
      "{/**/<script>alert(1)</script>/**/}",
      '글 {/* a */ [].constructor.constructor("return 7*6")() /* b */} 끝',
      '<div title={[].constructor.constructor("return 1")()}>x</div>',
    ]) {
      assert.deepEqual(await rules(body, true), ["error:mdx-expression"], body);
    }
    for (const body of ["글 {/* 주석 */} 끝", "{/* a */ /* b */}", '<div style={{border: 0, margin: "1px"}}>글</div>', "<div tabIndex={-1}>글</div>"]) {
      assert.deepEqual(await rules(body, true), [], body);
    }
  });
});

describe("checkContent: what a .md and a .mdx post can't do", () => {
  it("reports components in .md, as a warning in a draft", async () => {
    for (const body of ['<Figure src="/blog/images/a.png" alt="a" caption="그림 1. 보" />', '<Callout type="tip">\n본문\n</Callout>']) {
      assert.deepEqual(await rules(body), ["error:mdx-component"], body);
      assert.deepEqual((await checkContent(body, { draft: true })).map((f) => f.severity), ["warning"], body);
      assert.deepEqual(await rules(body, true), [], body);
    }
    for (const body of ['<!-- <Figure src="a" /> -->', "`<Figure>`는", "```mdx\n<Callout>\n```", '<figure><img src="/blog/images/a.png" alt="a" width="3" height="2"></figure>']) {
      assert.deepEqual(await rules(body), [], body);
    }
  });

  it("warns that a word in angle brackets vanishes from a .md post", async () => {
    const found = await checkContent("std::vector<double> x를 쓴다.\nList<int>와 Map<String, Integer>를 쓴다.\n\n<!-- 메모\n<memo> -->\n<your-name>을 바꾼다.");
    assert.deepEqual(found.map((f) => [f.severity, f.rule, f.line, /^<\S+>(?=는)/.exec(f.message)?.[0]]), [
      ["warning", "html-tag", 1, "<double>"],
      ["warning", "html-tag", 2, "<int>"],
      ["warning", "html-tag", 6, "<your-name>"],
    ]);
    for (const fine of [
      "`vector<double>`와 \\<your-name>, a < b, <https://example.com>",
      "```cpp\nstd::vector<double> x;\n```",
      "<details open>\n<summary>더 보기</summary>\n\n본문<br>\n\n</details>",
      "<ul>\n<li>하나\n<li>둘\n</ul>",
      'H<sub>2</sub>O, <kbd title="a > b">Ctrl</kbd>, <SPAN>글</span>',
      '<svg viewBox="0 0 1 1"><path d="M0 0" /></svg>',
    ]) {
      assert.deepEqual(await rules(fine), [], fine);
    }
    // In .mdx the same words stop the build.
    assert.deepEqual(await rules("std::vector<double> x", true), ["error:mdx-syntax"]);
  });

  it("warns about indented code in .mdx only", async () => {
    const body = "코드:\n\n    pip install numpy\n\n끝";
    assert.deepEqual(await rules(body, true), ["warning:literal-markup"]);
    assert.deepEqual(await rules(body), []);
    for (const fine of ["- 항목\n\n    이어지는 문단", "1. 하나\n\n    ```bash\n    ls\n    ```", "한 줄\n    이어지는 줄"]) {
      assert.deepEqual(await rules(fine, true), [], fine);
    }
  });

  it("says how to number a formula written within a line", async () => {
    const [finding] = await checkContent("$$x \\tag{1}$$");
    assert.match(finding?.message ?? "", /앞줄과 뒷줄/);
  });
});
