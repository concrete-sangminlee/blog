import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { captionNumber, equationId, figureId, numberedTargets, plainTag, tableId } from "../../src/lib/anchors.ts";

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

describe("tableId", () => {
  it("numbers a caption that starts with the number and a full stop or colon", () => {
    assert.equal(tableId("표 2. 물성"), "tbl-2");
    assert.equal(tableId("표 2: 물성"), "tbl-2");
    assert.equal(tableId("Table 3.1. Results"), "tbl-3.1");
    assert.equal(tableId("표 3-1.물성"), "tbl-3-1");
    assert.equal(tableId("표 2."), "tbl-2");
  });

  it("leaves sentences about a table alone", () => {
    for (const text of ["표 2에서 보듯 오차가 준다.", "표 2 아래의 값", "표 2.5배로 늘었다", "표 2", "표본 3. 결과", "앞의 표 2. 물성"]) assert.equal(tableId(text), null, text);
  });
});

describe("captionNumber", () => {
  it("returns the number as written, with its mark", () => {
    for (const [caption, number] of [
      ["그림 2. 처짐", "그림 2."],
      ["그림 1(a). 하중", "그림 1(a)."],
      ["Fig. 3-1: Modes", "Fig. 3-1:"],
      ["표 2.물성", "표 2."],
      ["그림 4 모드", "그림 4"],
    ] as const) assert.equal(captionNumber(caption), number);
    for (const caption of ["단순보 처짐", "그림 10개를 비교", "그림 2에서 본 모드", "", undefined]) assert.equal(captionNumber(caption), "", String(caption));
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

  it("lists tables by the caption above them, with or without a blank line, in either file type", () => {
    const table = "| a | b |\n| --- | ---: |\n| 1 | 2 |";
    const listed = (body: string) => numberedTargets(body).map(({ id, label, hint }) => `${id} ${label} ${hint}`);
    assert.deepEqual(listed(`표 1. 물성\n${table}\n\n**표 2.** $h$에 따른 결과\n\n${table}\n\n**Table 3: 긴 설명이\n두 줄이다**\n\n\na | b\n--- | ---\n1 | 2`), [
      "tbl-1 표 1 물성",
      "tbl-2 표 2 $h$에 따른 결과",
      "tbl-3 Table 3 긴 설명이 두 줄이다",
    ]);
    assert.deepEqual(listed(`## 결과\n*표 4. 물성*\n${table}`), ["tbl-4 표 4 물성"], "right below a heading, in italics");
    assert.deepEqual(listed(`표 1에서 보듯 줄어든다.\n\n${table}\n\n표 2. 표가 없는 문단\n\n글\n\n앞 문장에 이어\n표 3. 물성\n\n${table}`), []);
  });

  it("skips code", () => {
    assert.deepEqual(numberedTargets("```tex\n$$\nx \\tag{1}\n$$\n```"), []);
  });
});
