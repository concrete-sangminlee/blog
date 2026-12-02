import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { closestPost, editDistance, requestedSegments, requestedSlug } from "../../src/lib/suggest.ts";

const posts = [
  { id: "structural-analysis-notes", title: "단순보 처짐" },
  { id: "attention-basics", title: "어텐션" },
  { id: "구조-해석-입문", title: "구조 해석 입문" },
];

describe("editDistance", () => {
  it("counts insertions, deletions and substitutions", () => {
    assert.equal(editDistance("kitten", "sitting"), 3);
    assert.equal(editDistance("", "abc"), 3);
    assert.equal(editDistance("같다", "같다"), 0);
    assert.equal(editDistance("구조해석", "구조-해석"), 1);
  });
});

describe("requestedSlug", () => {
  it("extracts and decodes the last path segment", () => {
    assert.equal(requestedSlug("/blog/attention-basic/", "/blog/"), "attention-basic");
    assert.equal(requestedSlug("/blog/%EA%B5%AC%EC%A1%B0-%ED%95%B4%EC%84%9D/", "/blog/"), "구조-해석");
    assert.equal(requestedSlug("/blog/old/path/Attention_Basics.html", "/blog/"), "attention-basics");
    assert.equal(requestedSlug("/blog/", "/blog/"), "");
    // Cut off inside an escape: decode what is complete.
    assert.equal(requestedSlug("/blog/%E0%A4%A/", "/blog/"), "");
    assert.equal(requestedSlug("/blog/%ED%95%9C%EA%B8%80-%EC%8A%AC%EB%9F%AC%EA", "/blog/"), "한글-슬러");
  });

  it("returns every segment, last first", () => {
    assert.deepEqual(requestedSegments("/blog/attention-basics/amp/", "/blog/"), ["amp", "attention-basics"]);
    assert.deepEqual(requestedSegments("/blog/posts/attention-basics/", "/blog/"), ["attention-basics", "posts"]);
  });
});

describe("closestPost", () => {
  it("finds typos and truncations", () => {
    assert.equal(closestPost("attention-basic", posts)?.id, "attention-basics");
    assert.equal(closestPost("structual-analysis-note", posts)?.id, "structural-analysis-notes");
    assert.equal(closestPost("structural", posts)?.id, "structural-analysis-notes");
    assert.equal(closestPost("구조-해석", posts)?.id, "구조-해석-입문");
  });

  it("looks at every segment and prefers near-exact spellings to substrings", () => {
    const withPages = [...posts, { id: "mixedcase-post", title: "x" }, { id: "posts", title: "전체 글" }, { id: "about", title: "소개" }];
    assert.equal(closestPost(requestedSegments("/blog/attention-basics/2/", "/blog/"), withPages)?.id, "attention-basics");
    assert.equal(closestPost(requestedSegments("/blog/About/", "/blog/"), withPages)?.id, "about");
    assert.equal(closestPost(requestedSegments("/blog/post/", "/blog/"), withPages)?.id, "posts");
    assert.equal(closestPost(requestedSegments("/blog/%EA%B5%AC%EC%A1%B0-%ED%95%B4%EC%84", "/blog/"), withPages)?.id, "구조-해석-입문");
  });

  it("stays quiet when nothing is close", () => {
    assert.equal(closestPost("completely-unrelated-words", posts), null);
    assert.equal(closestPost("", posts), null);
    assert.equal(closestPost("abc", []), null);
  });
});
