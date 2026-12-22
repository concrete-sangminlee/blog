import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mergeAutosave } from "../../src/admin/autosave.ts";
import { bodyLine } from "../../src/admin/lines.ts";
import { displayMath, previewSource } from "../../src/admin/preview.ts";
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

  it("escapes component attributes", () => {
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
});
