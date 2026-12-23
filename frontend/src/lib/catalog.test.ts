import { describe, expect, it } from "vitest";
import {
  checkKeyword,
  everyText,
  keywordStatusText,
  relativeTime,
  sinceTime,
} from "./catalog";

describe("sinceTime", () => {
  it("something that happened is never still to come", () => {
    // The bot's clock ahead of the browser's, or the page's "now" a minute old.
    expect(sinceTime(1000 + 60, 1000)).toBe("just now");
    expect(sinceTime(1000, 1000)).toBe("just now");
    expect(sinceTime(0, 7200)).toBe("2 hours ago");
  });
});

describe("checkKeyword", () => {
  it("tidies what was typed", () => {
    expect(checkKeyword("  game   soundtracks ")).toEqual({ keyword: "game soundtracks" });
    expect(checkKeyword("아이유")).toEqual({ keyword: "아이유" });
    expect(checkKeyword("k".repeat(60))).toEqual({ keyword: "k".repeat(60) });
  });

  it.each(["", " ", "x", "k".repeat(61), "https://a.test", "see http://a.test", "www.a.test"])(
    "refuses %j with a reason",
    (typed) => {
      const result = checkKeyword(typed);
      expect("error" in result && result.error.length > 10).toBe(true);
    },
  );

  it("refuses one already on the list, whatever its capitals", () => {
    expect(checkKeyword("K-Pop", ["k-pop"])).toEqual({
      error: "The keyword “K-Pop” is already on the list.",
    });
  });
});

describe("times", () => {
  const now = 1_800_000_000;
  it.each([
    [30, "soon"],
    [-30, "just now"],
    [600, "in 10 minutes"],
    [-60 * 60, "1 hour ago"],
    [5 * 3600, "in 5 hours"],
    [-2 * 86_400, "2 days ago"],
    [7 * 86_400, "in 7 days"],
  ])("%d seconds from now reads %j", (delta, text) => {
    expect(relativeTime(now + delta, now)).toBe(text);
  });

  it("names the interval in days when it is whole days", () => {
    expect(everyText(168)).toBe("every 7 days");
    expect(everyText(24)).toBe("every 1 day");
    expect(everyText(36)).toBe("every 36 hours");
  });

  it("a keyword due again says what it found last time", () => {
    expect(keywordStatusText({ status: "queued", lastRunAt: now - 9, lastAdded: 1 }, now)).toBe(
      "Due for its next search · 1 new song last time",
    );
    expect(keywordStatusText({ status: "over-limit" }, now, 10)).toBe(
      "Not searched — over this server's limit of 10 keywords",
    );
    expect(keywordStatusText({ status: "invalid" }, now)).toBe("Not a usable keyword — remove it");
  });
});
