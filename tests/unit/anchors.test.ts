import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { equationId, figureId, numberedTargets, plainTag } from "../../src/lib/anchors.ts";

describe("equationId", () => {
  it("reads the tag's TeX and its rendered text the same way", () => {
    assert.equal(equationId("3.14"), "eq-3.14");
    assert.equal(equationId("(3.14)"), "eq-3.14");
    assert.equal(equationId(" 2-1a "), "eq-2-1a");
    assert.equal(equationId("A 1"), "eq-A-1");
    assert.equal(equationId("식 2"), "eq-식-2");
    assert.equal(equationId("3.1--2"), "eq-3.1-2");
    assert.equal(equationId("(3.1–2)"), "eq-3.1-2", "KaTeX draws -- as an en dash");
  });

  it("gives no id to a tag made only of symbols", () => {
    assert.equal(equationId("(∗)"), null);
    assert.equal(equationId(""), null);
  });
});

describe("figureId", () => {
  it("numbers figures whose caption starts with the number", () => {
    assert.equal(figureId("그림 1. 단순보 처짐"), "fig-1");
    assert.equal(figureId("그림 1(a). 하중"), "fig-1a");
    assert.equal(figureId("Figure 2 (B) Load"), "fig-2b");
    assert.equal(figureId("그림 1(계속)"), "fig-1");
    assert.equal(figureId("그림2 처짐"), "fig-2");
    assert.equal(figureId("Fig. 3-1 Mode shapes"), "fig-3-1");
    assert.equal(figureId("Figure 4b: detail"), "fig-4b");
  });

  it("ignores unnumbered captions", () => {
    assert.equal(figureId("단순보 처짐 (그림 1 참고)"), null);
    assert.equal(figureId("그림자 길이"), null);
    assert.equal(figureId("그림 10개를 비교"), null);
    assert.equal(figureId(undefined), null);
  });
});

describe("plainTag", () => {
  it("accepts tags whose id is the same before and after KaTeX", () => {
    assert.ok(plainTag("3.14"));
    assert.ok(!plainTag("\\ast"));
  });
});

describe("numberedTargets", () => {
  it("lists numbered equations and figures in reading order, once each", () => {
    const body = [
      '<Figure src="/a.png" alt="a > b" caption="그림 1. 처짐" />',
      "$$\nx = 1 \\tag{2.1}\n$$",
      "$$\ny\n$$",
      "$$\nz \\tag*{A}\n$$",
      "$$\nw \\tag{2.1}\n$$",
      "<Figure src='/b.png' alt='b' caption='Fig. 3: Modes' />",
    ].join("\n\n");
    assert.deepEqual(numberedTargets(body), [
      { id: "fig-1", label: "그림 1", hint: "처짐" },
      { id: "eq-2.1", label: "식 (2.1)", hint: "x = 1" },
      { id: "eq-A", label: "식 A", hint: "z" },
      { id: "fig-3", label: "Fig. 3", hint: "Modes" },
    ]);
  });

  it("reads a caption written as {\"…\"}", () => {
    assert.deepEqual(numberedTargets('<Figure src="/a.png" alt="a" caption={"그림 4. 모드"} />'), [{ id: "fig-4", label: "그림 4", hint: "모드" }]);
  });

  it("leaves out a formula within a line, which gets no number", () => {
    assert.deepEqual(numberedTargets("$$x \\tag{1}$$ 다음\n\n$$\ny \\tag{2}\n$$").map((t) => t.id), ["eq-2"]);
  });

  it("skips code", () => {
    assert.deepEqual(numberedTargets("```tex\n$$\nx \\tag{1}\n$$\n```"), []);
  });
});
