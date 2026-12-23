import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { Marked } from "marked";
import {
  autosaveKey,
  mergeAutosave,
  moveAutosave,
  readAutosaves,
  releaseAutosaves,
  removeAutosave,
  renameAutosaves,
  restoreAutosave,
  storeAutosave,
} from "../../src/admin/autosave.ts";
import { bodyLine } from "../../src/admin/lines.ts";
import { displayMath, mathExtensions, previewSource } from "../../src/admin/preview.ts";
import { serializePost } from "../../src/lib/frontmatter.ts";

const post = (description: string, body: string, extra: Record<string, unknown> = {}) =>
  serializePost({ title: "제목", description, tags: ["a"], draft: true, ...extra }, body);

describe("mergeAutosave", () => {
  const base = post("원래 설명", "원래 본문\n");

  it("keeps the other device's changes where the author changed nothing", () => {
    const local = post("고친 설명", "원래 본문\n");
    const remote = post("원래 설명", "다른 기기의 본문\n", { featured: true });
    const merged = mergeAutosave(base, local, remote);
    assert.equal(merged.data["description"], "고친 설명", "local field change wins");
    assert.equal(merged.data["featured"], true, "remote-only key kept");
    assert.equal(merged.body.trim(), "다른 기기의 본문");
    assert.equal(merged.bodyConflict, false);
  });

  it("reports a body both sides changed, keeping the local one", () => {
    const merged = mergeAutosave(base, post("원래 설명", "이 기기\n"), post("원래 설명", "다른 기기\n"));
    assert.equal(merged.body.trim(), "이 기기");
    assert.equal(merged.bodyConflict, true);
    assert.equal(merged.remoteBody.trim(), "다른 기기");
  });

  it("removes a key the author deleted", () => {
    const withImage = post("원래 설명", "본문\n", { image: { url: "/blog/images/a.png", alt: "a" } });
    const merged = mergeAutosave(withImage, post("원래 설명", "본문\n"), withImage);
    assert.equal(merged.data["image"], undefined);
  });
});

describe("autosave records", () => {
  const stored = new Map<string, string>();
  let capacity = Infinity;
  beforeEach(() => {
    stored.clear();
    capacity = Infinity;
  });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: {
      get length() {
        return stored.size;
      },
      key: (i: number) => [...stored.keys()][i] ?? null,
      getItem: (key: string) => stored.get(key) ?? null,
      removeItem: (key: string) => void stored.delete(key),
      setItem: (key: string, value: string) => {
        const others = [...stored].reduce((n, [k, v]) => n + (k === key ? 0 : k.length + v.length), 0);
        if (others + key.length + value.length > capacity) throw new Error("QuotaExceededError");
        stored.set(key, value);
      },
    },
  });
  const path = "src/content/blog/a.mdx";

  it("lists a post's records newest first, older versions' included, and no other post's", () => {
    storeAutosave(autosaveKey(null, "x"), { text: "하나", at: 1 });
    storeAutosave(autosaveKey(null, "y"), { text: "둘", at: 3 });
    stored.set("blog-admin:autosave:new", JSON.stringify({ text: "옛 버전", at: 2 }));
    stored.set("blog-admin:autosave:new#broken", "{");
    storeAutosave(autosaveKey(path, "x"), { text: "다른 글", at: 4 });
    assert.deepEqual(readAutosaves(null).map((a) => a.text), ["둘", "옛 버전", "하나"]);
    removeAutosave(readAutosaves(null)[0]?.key ?? "");
    assert.deepEqual(readAutosaves(null).map((a) => a.text), ["옛 버전", "하나"]);
  });

  it("never loses a record when the storage is full", () => {
    const key = autosaveKey(null, "x");
    assert.equal(storeAutosave(key, { text: "원래", at: 1 }), true);
    capacity = [...stored].reduce((n, [k, v]) => n + k.length + v.length, 0);
    assert.equal(storeAutosave(key, { text: "더 긴 본문", at: 2 }), false);
    const [saved] = readAutosaves(null);
    assert.ok(saved);
    moveAutosave(saved, autosaveKey(null, "same"));
    assert.deepEqual(readAutosaves(null).map((a) => a.text), ["원래"], "a move needs no extra room");
    const [moved] = readAutosaves(null);
    assert.ok(moved);
    moveAutosave(moved, autosaveKey(null, "a-much-longer-id"));
    assert.deepEqual(readAutosaves(null).map((a) => a.text), ["원래"], "put back when it doesn't fit");
  });

  it("moves records along with a renamed draft, keeping an address the author chose", () => {
    storeAutosave(autosaveKey(path, "x"), { text: "하나", at: 2, slug: "a" });
    storeAutosave(autosaveKey(path, "y"), { text: "둘", at: 1, slug: "c" });
    renameAutosaves({ path, slug: "a" }, { path: "src/content/blog/b.mdx", slug: "b" });
    assert.deepEqual(readAutosaves(path), []);
    assert.deepEqual(readAutosaves("src/content/blog/b.mdx").map((a) => [a.text, a.slug]), [["하나", "b"], ["둘", "c"]]);
  });

  it("offers the autosaves of a post that is gone from GitHub as new posts", () => {
    storeAutosave(autosaveKey(path, "x"), { text: "지운 글", at: 3, slug: "a" });
    stored.set("blog-admin:autosave:src/content/blog/b.mdx", JSON.stringify({ text: "옛 버전", at: 2 }));
    stored.set("blog-admin:autosave:src/content/blog/d.mdx", JSON.stringify({ text: "옛 버전 둘", at: 1 }));
    storeAutosave(autosaveKey("src/content/blog/c.mdx", "x"), { text: "있는 글", at: 1 });
    releaseAutosaves(["src/content/blog/c.mdx"]);
    assert.deepEqual(readAutosaves(null).map((a) => [a.text, a.slug]), [["지운 글", "a"], ["옛 버전", undefined], ["옛 버전 둘", undefined]]);
    assert.deepEqual(readAutosaves("src/content/blog/c.mdx").map((a) => a.text), ["있는 글"]);
  });
});

describe("restoreAutosave", () => {
  const mine = post("설명", "이 기기\n");
  const theirs = post("설명", "다른 기기\n");

  it("keeps reporting an unconfirmed body conflict, also after GitHub's other fields change", () => {
    const saved = { text: mine, at: 0, baseSha: "s1", baseText: theirs, bodyConflict: true };
    assert.equal(restoreAutosave(saved, { sha: "s1", text: theirs }).remoteBody?.trim(), "다른 기기");
    const later = restoreAutosave(saved, { sha: "s2", text: post("고친 설명", "다른 기기\n") });
    assert.equal(later.remoteBody?.trim(), "다른 기기");
    assert.equal(later.data["description"], "고친 설명");
    assert.equal(restoreAutosave({ ...saved, text: theirs }, { sha: "s1", text: theirs }).remoteBody, null, "settled by hand");
    assert.equal(restoreAutosave({ ...saved, bodyConflict: false }, { sha: "s1", text: theirs }).remoteBody, null);
  });
});

describe("bodyLine", () => {
  it("maps a file line to the editor's body line", () => {
    const text = post("설명", "첫 줄\n\n셋째 줄\n");
    const third = text.split("\n").indexOf("셋째 줄") + 1;
    assert.equal(bodyLine(third, text, "첫 줄\n\n셋째 줄\n"), 3);
    // Leading blank lines in the editor are dropped from the file.
    assert.equal(bodyLine(third, text, "\n\n첫 줄\n\n셋째 줄\n"), 5);
  });
});

describe("previewSource", () => {
  it("leaves code fences alone and drops MDX imports outside them", () => {
    const { markdown } = previewSource('import X from "y";\n\n```python\nimport numpy as np\nexport_value = 1\n```\n');
    assert.doesNotMatch(markdown, /import X/);
    assert.match(markdown, /import numpy as np\nexport_value = 1/);
  });

  it("numbers footnote references and collects their definitions", () => {
    const { markdown, footnotes } = previewSource("가[^b] 나[^a] 다[^b]\n\n[^a]: 에이\n[^b]: 비\n");
    assert.match(markdown, /가<sup class="fn-ref"><a href="#fn-1">1<\/a><\/sup> 나<sup class="fn-ref"><a href="#fn-2">2<\/a><\/sup> 다<sup class="fn-ref"><a href="#fn-1">1/);
    assert.deepEqual(footnotes, [
      { label: "b", text: "비" },
      { label: "a", text: "에이" },
    ]);
  });

  it("ends a code block opened on a list marker's line or inside a quote", () => {
    for (const code of ["1. ```bash\n   npm i\n   ```\n2. 실행", "> ```\n> a\n> ```", "> ```\n> a"]) {
      const { markdown, footnotes } = previewSource(`${code}\n\n본문[^1]\n\n[^1]: 각주\n`);
      assert.equal(footnotes.length, 1, code);
      assert.doesNotMatch(markdown, /\[\^1\]/, code);
    }
  });

  it("escapes component attributes", () => {
    assert.match(previewSource('<Figure src={"/a.png"} alt="a" caption={"그림 1. 보"} />').markdown, /id="fig-1"><img src="\/a.png".*<figcaption>그림 1\. 보</);
    const { markdown } = previewSource('<Figure src="/a.png" alt="a<b" caption="x & y" />');
    assert.match(markdown, /alt="a&lt;b"/);
    assert.match(markdown, /<figcaption>x &amp; y<\/figcaption>/);
  });

  it("gives numbered equations and figures the ids the site gives them", () => {
    assert.equal(displayMath("x \\tag{3.14}", "X"), '<div class="math-display" id="eq-3.14">X</div>');
    assert.equal(displayMath("x", "X"), '<div class="math-display">X</div>');
    assert.equal(displayMath("a \\tag{1} \\\\ b \\tag{2}", "X"), '<div class="math-display" id="eq-1"><span id="eq-2"></span>X</div>');
    const { markdown } = previewSource(`<Figure src="/a.png" alt="a" caption="그림 2. Young's modulus" />`);
    assert.match(markdown, /<figure id="fig-2">/);
    assert.match(markdown, /<figcaption>그림 2\. Young's modulus<\/figcaption>/);
  });

  it("leaves inline code alone and numbers only defined references", () => {
    const { markdown, footnotes } = previewSource("`[^0-9]+`와 `<Callout>`, ``a`[^1]``, [^없음] 그리고 [^1].\n\n짝 없는 ` 뒤\n\n다시[^1] `\n\n[^1]: 하나\n");
    assert.match(markdown, /^`\[\^0-9\]\+`와 `<Callout>`, ``a`\[\^1\]``, \[\^없음\] 그리고 <sup class="fn-ref"><a href="#fn-1">1</);
    assert.match(markdown, /다시<sup/, "a stray backtick stops at the blank line");
    assert.deepEqual(footnotes, [{ label: "1", text: "하나" }]);
  });

  it("reads components written over several lines", () => {
    const { markdown } = previewSource('<Figure\n  src="/a.png"\n  alt="a > b"\n  caption="그림 2. 결과"\n/>\n\n<Callout\n  type="tip"\n>\n내용\n</Callout>');
    assert.match(markdown, /^<figure id="fig-2"><img src="\/a\.png" alt="a &gt; b"><figcaption>그림 2\. 결과<\/figcaption><\/figure>\n/);
    assert.match(markdown, /<div class="callout callout-tip"><strong>팁<\/strong>/);
  });
});

describe("mathExtensions", () => {
  const html = (source: string) =>
    new Marked({ extensions: mathExtensions((tex, display) => `[${display ? "D" : "I"}:${tex}]`) }).parse(source, { async: false }).trim();

  it("shows what the build shows", () => {
    assert.equal(html("$$\na\n+ b\n$$"), '<div class="math-display">[D:a\n+ b]</div>');
    assert.equal(html("$$E = mc^2$$"), "<p>[I:E = mc^2]</p>");
    assert.equal(html("앞 $x$ 뒤 $$y$$ 끝"), "<p>앞 [I:x] 뒤 [I:y] 끝</p>");
    assert.equal(html("문단\n$$\na\n$$\n다음"), '<p>문단</p>\n<div class="math-display">[D:a]</div><p>다음</p>');
    // Text after the opening $$ is dropped, and the next formula is unaffected.
    assert.equal(html("$$ a = b\n+ c\n$$\n\n글\n\n$$\nx\n$$"), '<div class="math-display">[D:+ c]</div><p>글</p>\n<div class="math-display">[D:x]</div>');
    // Mistakes the build doesn't forgive: a formula never closed, and prices.
    assert.equal(html("$$a\n+ b$$\n\n글"), '<div class="math-display">[D:+ b$$\n\n글]</div>');
    assert.equal(html("커피는 $5, 차는 $6"), "<p>커피는 [I:5, 차는]6</p>");
    assert.equal(html("커피는 \\$5, 차는 \\$6"), "<p>커피는 $5, 차는 $6</p>");
  });
});
