import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import sharp from "sharp";
import { breakableTitle, titleSize } from "../../src/lib/social-card.ts";
import { renderSocialCard } from "../../src/utils/og-image.ts";

const read = (rel: string) => readFile(new URL(`../../src/${rel}`, import.meta.url), "utf8");

it("draws social cards in the site's dark palette", async () => {
  const [card, css] = await Promise.all([read("utils/og-image.ts"), read("styles/global.css")]);
  const pairs = { bg: "bg", text: "text-primary", secondary: "text-secondary", muted: "text-muted", accent: "accent" };
  for (const [name, variable] of Object.entries(pairs)) {
    const drawn = new RegExp(`\\b${name}: "(#[0-9a-f]{6})"`).exec(card)?.[1];
    // The first definition is the screen's; print redefines them later.
    const site = new RegExp(`--${variable}: (#[0-9a-f]{6});`).exec(css)?.[1];
    assert.ok(site, `--${variable} in global.css`);
    assert.equal(drawn, site, name);
  }
});

const LONG = "철근콘크리트 보의 균열 폭을 신경망으로 예측할 때 데이터가 부족하면 생기는 문제와 물리 기반 손실 함수";
const IDENTIFIER = "torch.nn.functional.scaled_dot_product_attention 마스크 이해하기";
const LONG_WORDS = "프리스트레스트콘크리트 비선형유한요소해석 결과를검증하기";

describe("titleSize", () => {
  it("steps down as the title grows", () => {
    assert.equal(titleSize("단순보 처짐 계산하기"), 78);
    assert.equal(titleSize("콘크리트 압축강도 예측 모델의 외삽 성능 점검하기"), 70);
    assert.equal(titleSize("콘크리트 압축강도 예측 모델의 외삽 성능을 여러 데이터로 점검하기"), 60);
    assert.equal(titleSize(LONG), 52);
  });

  it("fits a word that can't be broken on one line", () => {
    assert.equal(titleSize("프리스트레스트콘크리트공법"), 70);
    assert.equal(titleSize("프리스트레스트콘크리트교량설계기준해설"), 48);
    // Long identifiers may break after . and _, so they count in parts.
    assert.equal(breakableTitle(IDENTIFIER).split("\u200B").length, 7);
    assert.ok(titleSize(IDENTIFIER) >= 60);
  });

  it("takes three lines only at 60px or less", () => {
    // 27 units: 70px by length, but each word needs a line of its own.
    assert.equal(titleSize(LONG_WORDS), 60);
  });
});

describe("renderSocialCard", () => {
  const DESCRIPTION = "질량 행렬과 강성 행렬에서 고유 진동수와 모드를 구하고, 간단한 3층 전단 건물로 확인한 다음 결과를 비교해 본다.";
  const render = (title: string, options: { description?: string; tags?: string[] } = {}) =>
    renderSocialCard({ site: "Sang Min Lee’s Blog", title, description: DESCRIPTION, tags: ["구조공학"], footer: "2026년 2월 14일", ...options });

  it("keeps every title and description clear of the rule and the margins", async () => {
    const manyTags = ["아주 긴 태그 이름을 붙인 경우의 확인", "물리 기반 학습과 유한요소해석", "콘크리트 구조 설계", "내진 설계"];
    for (const [title, tags] of [["'어텐션'은 무엇을 보는가: 가중합으로 다시 읽기"], [LONG, manyTags], [IDENTIFIER], [LONG_WORDS]] as const) {
      const { data, info } = await sharp(await render(title, tags && { tags: [...tags] })).raw().toBuffer({ resolveWithObject: true });
      assert.deepEqual([info.width, info.height], [1200, 630]);
      const drawn = (x: number, y: number) => (data[(y * info.width + x) * info.channels] ?? 0) > 0x18;
      const row = (y: number) => Array.from({ length: info.width }, (_, x) => x).filter((x) => drawn(x, y));
      const rows = Array.from({ length: info.height }, (_, y) => row(y));
      const rule = rows.findIndex((xs) => xs.length > 1000);
      assert.ok(rule > 480, `${title}: the rule is at ${rule}`);
      assert.ok(rows.slice(rule - 24, rule).every((xs) => xs.length === 0), `${title}: text ends above the rule`);
      const xs = rows.flat();
      assert.ok(xs.reduce((a, b) => Math.min(a, b)) >= 79, `${title}: left margin`);
      assert.ok(xs.reduce((a, b) => Math.max(a, b)) <= 1121, `${title}: right margin`);
    }
  });

  it("warns about the characters that come out as boxes, and only those", async (t) => {
    const warn = t.mock.method(console, "warn", () => {});
    // Hanja and ∇ aren't in Pretendard: there Noto Serif KR draws them.
    await render("∇·σ = 0 과 좌굴(座屈), ㄱ형강", { description: "∇·σ = 0 과 좌굴(座屈)을 설명하는 문장이다.", tags: ["座屈", "∇"] });
    assert.equal(warn.mock.callCount(), 0);
    await render("다리 🌉 이야기", { description: "이 설명에는 𓀀 문자가 있다." });
    assert.equal(warn.mock.callCount(), 1);
    assert.match(String(warn.mock.calls[0]?.arguments[0]), /\[social-card\] "다리 🌉 이야기": .*"🌉".*"𓀀"/);
  });
});
