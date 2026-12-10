import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { checkContent } from "../../src/lib/content-check.ts";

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
    assert.deepEqual(await rules('<img src="/blog/images/a.png" width="300">'), ["error:image-alt"]);
  });
});

describe("checkContent: active HTML (posts share an origin with the admin)", () => {
  it("rejects script, handlers, javascript: URLs and same-site frames", async () => {
    assert.deepEqual(await rules("<script>alert(1)</script>"), ["error:active-html"]);
    assert.deepEqual(await rules('<img src="x" alt="a" onerror="alert(1)">'), ["error:active-html"]);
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
