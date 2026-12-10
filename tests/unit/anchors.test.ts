import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { equationId, figureId, plainTag } from "../../src/lib/anchors.ts";

describe("equationId", () => {
  it("reads the tag's TeX and its rendered text the same way", () => {
    assert.equal(equationId("3.14"), "eq-3.14");
    assert.equal(equationId("(3.14)"), "eq-3.14");
    assert.equal(equationId(" 2-1a "), "eq-2-1a");
    assert.equal(equationId("A 1"), "eq-A-1");
    assert.equal(equationId("식 2"), "eq-식-2");
  });

  it("gives no id to a tag made only of symbols", () => {
    assert.equal(equationId("(∗)"), null);
    assert.equal(equationId(""), null);
  });
});

describe("figureId", () => {
  it("numbers figures whose caption starts with the number", () => {
    assert.equal(figureId("그림 1. 단순보 처짐"), "fig-1");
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
