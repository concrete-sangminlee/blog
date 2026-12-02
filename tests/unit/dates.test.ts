import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { toSiteIso } from "../../src/lib/dates.ts";

describe("toSiteIso", () => {
  it("writes the instant in Korea time with its offset", () => {
    // 08:00 KST is still the previous day in UTC: the date part must not be.
    assert.equal(toSiteIso(new Date("2026-01-19T23:00:00Z")), "2026-01-20T08:00:00+09:00");
    assert.equal(toSiteIso(new Date("2026-01-20T14:30:15Z")), "2026-01-20T23:30:15+09:00");
    assert.equal(new Date(toSiteIso(new Date("2026-06-01T00:00:00Z"))).toISOString(), "2026-06-01T00:00:00.000Z");
  });
});
