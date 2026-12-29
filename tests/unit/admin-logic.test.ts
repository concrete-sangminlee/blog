import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { Marked } from "marked";
import markedCjkFriendly from "marked-cjk-friendly";
import {
  autosaveKey,
  mergeAutosave,
  moveAutosave,
  readAutosaves,
  releaseAutosaves,
  removeAutosave,
  renameAutosaves,
  restoreAutosave,
  settleAutosaves,
  storeAutosave,
} from "../../src/admin/autosave.ts";
import { brokenIncoming, describeIncoming, linkTargets, mentions, type Inspect, type ListedPost } from "../../src/admin/crosslinks.ts";
import { afterFailedPoll, MAX_FAILED_POLLS } from "../../src/admin/deploy-watch.ts";
import { bodyLine } from "../../src/admin/lines.ts";
import { displayMath, mathExtensions, numberedTables, previewSource, strikethrough } from "../../src/admin/preview.ts";
import { RANGES } from "./ranges.ts";
import { inspectContent } from "../../src/lib/content-check.ts";
import { serializePost } from "../../src/lib/frontmatter.ts";
import { checkSiteLinks } from "../../src/lib/links.ts";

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

  it("continues from a save that landed although its session never heard", () => {
    const file = { path, sha: "s1", text: "보낸 글" };
    // A new post, closed before the reply: nothing newer, so nothing to offer.
    storeAutosave(autosaveKey(null, "x"), { text: "보낸 글", at: 1, slug: "a", sent: { path, sha: "s1" } });
    // Written on after the lost reply: belongs to the post that now exists.
    storeAutosave(autosaveKey(null, "y"), { text: "보낸 글에 이어 쓴 글", at: 2, slug: "a", sent: { path, sha: "s1" } });
    // A draft renamed by that save: still under its old path.
    storeAutosave(autosaveKey("src/content/blog/old.mdx", "z"), { text: "주소를 바꾼 뒤 쓴 글", at: 3, baseSha: "s0", baseText: "옛 글", sent: { path, sha: "s1" } });
    // Not landed (or changed again since): left alone.
    storeAutosave(autosaveKey(null, "w"), { text: "다른 글", at: 4, sent: { path: "src/content/blog/b.mdx", sha: "s9" } });
    storeAutosave(autosaveKey(null, "v"), { text: "또 다른 글", at: 5, sent: { path, sha: "s2" } });
    settleAutosaves([file, { path: "src/content/blog/b.mdx", sha: "other", text: "" }]);
    assert.deepEqual(readAutosaves(null).map((a) => a.text), ["또 다른 글", "다른 글"]);
    assert.deepEqual(
      readAutosaves(path).map(({ key, at, ...rest }) => rest),
      [
        { text: "주소를 바꾼 뒤 쓴 글", baseSha: "s1", baseText: "보낸 글" },
        { text: "보낸 글에 이어 쓴 글", slug: "a", baseSha: "s1", baseText: "보낸 글" },
      ],
      "based on the landed file, and no longer waiting for an answer",
    );
    assert.deepEqual(readAutosaves("src/content/blog/old.mdx"), []);
    // Restored onto the landed file as written: no merge, no conflict.
    const [newest] = readAutosaves(path);
    assert.ok(newest);
    assert.equal(restoreAutosave({ ...newest, text: post("설명", "이어 쓴 본문\n") }, { sha: "s1", text: post("설명", "보낸 본문\n") }).remoteBody, null);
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

describe("previewSource in a .md post", () => {
  it("leaves components and import lines as the site shows them there", () => {
    const body = 'import 문은 여기서 글자다\n\n<Figure src="/a.png" alt="a" caption="그림 1. 보" />\n\n<Callout type="tip">\n팁\n</Callout>\n\n각주[^1]\n\n[^1]: 하나\n';
    const { markdown, footnotes } = previewSource(body, { mdx: false });
    assert.match(markdown, /^import 문은 여기서 글자다\n/);
    assert.match(markdown, /<Figure src="\/a\.png" alt="a" caption="그림 1\. 보" \/>/);
    assert.match(markdown, /<Callout type="tip">\n팁\n<\/Callout>/);
    assert.doesNotMatch(markdown, /<figure|class="callout/);
    assert.equal(footnotes.length, 1, "footnotes are Markdown, not MDX");
    assert.match(previewSource(body).markdown, /<figure id="fig-1">/);
  });
});

describe("links between posts", () => {
  const long = (...sections: string[]) => sections.map((title) => `## ${title}\n\n${"가".repeat(20)}\n`).join("\n");
  const listed = (id: string, body: string, { draft = false, name = `${id}.mdx` } = {}): ListedPost => ({
    id,
    title: `${id} 글`,
    draft,
    file: { name, text: serializePost({ title: `${id} 글`, draft }, body) },
  });
  let read: string[] = [];
  beforeEach(() => (read = []));
  const inspect: Inspect = (body, mdx) => {
    read.push(body.trim().split("\n")[0] ?? "");
    return inspectContent(body, { mdx });
  };
  const beam = listed("보-처짐", long("결과 비교", "가정"));
  const linking = listed("b", `첫 줄\n\n[보](/blog/보-처짐/)와 [결과](/blog/보-처짐/#결과-비교), [없는 절](/blog/보-처짐/#옛-제목)\n`);
  const encoded = listed("c", `첫 줄\n[결과](/blog/%EB%B3%B4-%EC%B2%98%EC%A7%90/#%EA%B2%B0%EA%B3%BC-%EB%B9%84%EA%B5%90)\n`, { name: "c.md" });
  const draft = listed("d", "[보](/blog/보-처짐/)\n", { draft: true });
  const unrelated = listed("e", "보-처짐이라는 낱말만 있고 [다른 글](/blog/b/)로 간다.\n");

  it("recognises an address written plainly or percent-encoded", () => {
    assert.equal(mentions("[보](/blog/보-처짐/#절)", "보-처짐"), true);
    assert.equal(mentions("[보](/blog/%EB%B3%B4-%EC%B2%98%EC%A7%90/)", "보-처짐"), true);
    assert.equal(mentions("[보](/blog/%eb%b3%b4-%ec%b2%98%ec%a7%90/)", "보-처짐"), true, "lower-case escapes");
    assert.equal(mentions("[보](/blog/%EB%B3%B4-처짐/)", "보-처짐"), true, "partly encoded");
    assert.equal(mentions("100%만큼 /blog/보-처짐-둘/ %ZZ", "보-처짐"), false);
    assert.equal(mentions("보-처짐", "보-처짐"), false, "the word alone is not an address");
  });

  it("checks a #section against the linked post's real ids, reading only the posts linked that way", async () => {
    const content = await inspectContent("[결과](/blog/보-처짐/#결과-비교), [틀린 절](/blog/보-처짐/#결과), [글](/blog/b/), [초안](/blog/d/#절)\n");
    const targets = await linkTargets([beam, linking, draft], content.links, inspect);
    assert.deepEqual(read, ["## 결과 비교"], "b is linked without a section, d is a draft");
    assert.deepEqual([...targets.keys()], ["보-처짐", "b"]);
    assert.equal(targets.get("b"), null);
    assert.deepEqual(
      checkSiteLinks(content.links, { posts: targets }).map((f) => f.message.replace(/\. .*/, "")),
      ["/blog/보-처짐/ 글에 #결과 절이 없습니다", "/blog/d/로 가는 링크가 있지만 발행된 글 중에 그 주소가 없습니다"],
    );
  });

  it("finds every link that breaks when a published post goes away", async () => {
    const broken = await brokenIncoming([linking, encoded, draft, unrelated], "보-처짐", undefined, inspect);
    assert.deepEqual(broken, [
      { title: "b 글", line: 3, hash: "" },
      { title: "c 글", line: 2, hash: "" },
    ]);
    assert.deepEqual(read, ["첫 줄", "첫 줄"], "a draft and a post that only has the word are not read");
    assert.deepEqual(describeIncoming(broken), ["“b 글” 글 본문 3행", "“c 글” 글 본문 2행"]);
  });

  it("finds the links to a section the post no longer has, and none while it has them", async () => {
    const ids = (await inspectContent(long("결과 비교", "가정"))).ids;
    const renamed = (await inspectContent(long("결과를 비교하기", "가정"))).ids;
    assert.deepEqual(await brokenIncoming([linking, encoded], "보-처짐", ids, inspect), [{ title: "b 글", line: 3, hash: "옛-제목" }]);
    const broken = await brokenIncoming([linking, encoded], "보-처짐", renamed, inspect);
    assert.deepEqual(broken, [
      { title: "b 글", line: 3, hash: "결과-비교" },
      { title: "b 글", line: 3, hash: "옛-제목" },
      { title: "c 글", line: 2, hash: "결과-비교" },
    ]);
    assert.deepEqual(describeIncoming(broken, 2), ["“b 글” 글 본문 3행(#결과-비교)", "“b 글” 글 본문 3행(#옛-제목)", "그 밖에 1곳"]);
    // Ids that can't all be known are not held against a link.
    assert.deepEqual(await brokenIncoming([linking], "보-처짐", null, inspect), []);
  });

  it("skips a post whose frontmatter can't be read", async () => {
    const unreadable: ListedPost = { id: "x", title: "x", draft: false, file: { name: "x.mdx", text: "frontmatter 없는 글 /blog/보-처짐/" } };
    assert.deepEqual(await brokenIncoming([unreadable], "보-처짐", undefined, inspect), []);
    const content = await inspectContent("[글](/blog/x/#절)\n");
    assert.equal((await linkTargets([unreadable], content.links, inspect)).get("x"), null);
  });
});

describe("afterFailedPoll", () => {
  it("keeps watching through what passes, and stops for what won't", () => {
    assert.equal(afterFailedPoll(502, "Bad gateway", 1, false), "retry");
    assert.equal(afterFailedPoll(-1, "네트워크 오류: GitHub에 연결할 수 없습니다.", 1, false), "retry", "a dropped connection");
    assert.equal(afterFailedPoll(0, "GitHub가 응답하지 않습니다. 잠시 뒤 다시 시도해 주세요.", MAX_FAILED_POLLS - 1, false), "retry", "a timeout");
    // GitHub answers 403 for a rate limit too; it is not a missing permission.
    assert.equal(afterFailedPoll(403, "GitHub API 사용량 제한에 걸렸습니다. 60초 뒤 다시 시도하세요.", 1, false), "retry");
    assert.equal(afterFailedPoll(403, "권한이 없습니다: Resource not accessible by personal access token", 1, false), "no-permission");
    assert.equal(afterFailedPoll(404, "Not Found", 1, false), "no-permission");
    assert.equal(afterFailedPoll(401, "토큰이 만료되었거나 올바르지 않습니다.", 1, false), "stop");
    assert.equal(afterFailedPoll(502, "Bad gateway", MAX_FAILED_POLLS, false), "stop", "out of reach for too long");
    assert.equal(afterFailedPoll(502, "Bad gateway", 1, true), "stop");
  });
});

describe("numberedTables", () => {
  it("shows a table's caption and gives the table the site's id", () => {
    const table = "| a |\n| --- |\n| 1 |";
    const html = (source: string) => numberedTables(new Marked({ gfm: true }).parse(source, { async: false }));
    for (const caption of ["**표 2.** 물성\n\n", "표 2. 물성\n"]) {
      assert.match(html(`앞\n\n${caption}${table}\n\n뒤`), /<p>앞<\/p>\n<figure id="tbl-2" class="table"><figcaption>.*물성<\/figcaption><table>[\s\S]*<\/table><\/figure>\s*<p>뒤<\/p>/);
    }
    assert.doesNotMatch(html(`표 2에서 보듯\n\n${table}`), /<figure/);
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

describe("strikethrough in the preview", () => {
  const marked = new Marked({ gfm: true }, markedCjkFriendly());
  marked.use({ tokenizer: strikethrough });
  const html = (body: string) => marked.parse(body, { async: false }).trim();

  it("keeps the ~ of a range and needs ~~, as the build does", () => {
    for (const body of RANGES) {
      assert.doesNotMatch(html(body), /<del>/, body);
      assert.equal(html(body).split("~").length, body.split("~").length, body);
    }
    assert.equal(html("~~취소(strike)~~는"), "<p><del>취소(strike)</del>는</p>");
    assert.equal(html("24~30, ~~31~35 MPa~~, 40~50"), "<p>24~30, <del>31~35 MPa</del>, 40~50</p>");
  });
});
