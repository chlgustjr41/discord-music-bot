import { describe, expect, it } from "vitest";
import type { Track } from "../types";
import {
  ARM_REST, ARM_SWEEP, LAP, TAIL, ago, armAt, armHeld, code, dialTurned, elapsedOf, long, many, moved, pagesOf,
  queueKeys, recordSeconds, recordTurn, reordered, shapeOf, shortTurn, shuffled, startsIn, time, without,
} from "./jukebox";

const track = (url: string, duration = 100): Track =>
  ({ title: url, artist: "a", url, thumbnail: "", duration, requestedBy: "Ada" });

describe("words", () => {
  it("counts, and tells times", () => {
    expect(many(1, "song")).toBe("1 song");
    expect(many(2, "person", "people")).toBe("2 people");
    expect(time(0)).toBe("0:00");
    expect(time(65)).toBe("1:05");
    expect(time(3725)).toMatch(/^1:02:05$|^62:05$/);
    expect([0, 59 * 60, 3599, 3600, 3900, 7199].map(long)).toEqual(["1 min", "59 min", "1 h", "1 h", "1 h 5 min", "2 h"]);
    expect(ago(0, 1000)).toBe("just now");
    expect(ago(0, 12 * 60_000)).toBe("12 min ago");
  });
});

describe("the queue", () => {
  it("keeps the same song twice apart", () => {
    const keys = queueKeys([track("a"), track("b"), track("a")]);
    expect(new Set(keys).size).toBe(3);
    // Taking the first away does not rename the others that are unique.
    expect(queueKeys([track("b"), track("a")])).toContain(keys[1]);
  });
  it("says when each song starts, and when all of them have ended", () => {
    expect(startsIn([track("a", 10), track("b", 20)], 5)).toEqual([5, 15, 35]);
  });
  it("moves a song and leaves the list it was given alone", () => {
    const list = ["a", "b", "c", "d"];
    expect(moved(list, 0, 2)).toEqual(["b", "c", "a", "d"]);
    expect(moved(list, 3, 0)).toEqual(["d", "a", "b", "c"]);
    expect(list).toEqual(["a", "b", "c", "d"]);
  });
  it("shuffles without losing or doubling a song", () => {
    const list = ["a", "b", "c", "d"];
    for (const roll of [0, 0.4, 0.999]) expect(shuffled(list, () => roll).sort()).toEqual(list);
    expect(shuffled(list, () => 0)).not.toEqual(list);
    expect(list).toEqual(["a", "b", "c", "d"]);
  });
  it("undoing an add takes the added copy, not the one that was there", () => {
    const before = { ...track("a"), requestedBy: "Milo" };
    const added = { ...track("a"), requestedBy: "Ada" };
    expect(without([before, track("b"), added], ["a"])).toEqual([before, track("b")]);
    expect(without([track("b")], ["gone"])).toEqual([track("b")]);
  });
});

describe("putting an order back", () => {
  const [a, b, c, d] = ["a", "b", "c", "d"].map((url) => track(url));
  it("restores the order", () => expect(reordered([a, b, c], [c, a, b])).toEqual([a, b, c]));
  it("keeps what was added since, at the end", () => expect(reordered([a, b], [b, d, a])).toEqual([a, b, d]));
  it("does not bring back a song that has started or was removed", () => expect(reordered([a, b, c], [c, b])).toEqual([b, c]));
  it("keeps both copies of a song that is in the queue twice", () => expect(reordered([a, b, a], [b, a, a])).toEqual([a, b, a]));
});

describe("the strips", () => {
  it("fits short lists in two columns and names each strip", () => {
    expect(shapeOf("top", 10, 3)).toEqual({ cols: 2, rows: 5 });
    expect(shapeOf("might", 24, 3)).toEqual({ cols: 2, rows: 6 });
    expect(shapeOf("all", 10, 3)).toEqual({ cols: 3, rows: 8 });
    expect(pagesOf("all", 25, 3)).toBe(2);
    expect(pagesOf("all", 0, 3)).toBe(1);
    expect(code(0, 6)).toBe("A1");
    expect(code(6, 6)).toBe("B1");
  });
});

describe("the record player", () => {
  it("goes the short way round", () => {
    expect(shortTurn(350)).toBe(-10);
    expect(shortTurn(-350)).toBe(10);
    expect(shortTurn(90)).toBe(90);
  });
  it("carries the arm from the edge to the end of the song, and off the record", () => {
    expect(armAt(0)).toBeCloseTo(0);
    expect(armAt(1)).toBe(-ARM_SWEEP);
    expect(armHeld(-ARM_SWEEP / 2)).toMatchObject({ off: false, done: 0.5 });
    expect(armHeld(ARM_REST).off).toBe(true);
  });
  it("turns once for a lap of the song, and stops at both of its ends", () => {
    expect(recordSeconds(30, 360)).toBe(30 + LAP);
    const back = recordTurn(0, -100_000, 30, 200);
    expect(recordSeconds(30, back)).toBeCloseTo(0);
    const on = recordTurn(0, 100_000, 30, 200);
    expect(recordSeconds(30, on)).toBeCloseTo(200 - TAIL);
  });
  it("turns the dial over its travel and no further", () => {
    expect(dialTurned(50, 27)).toBeCloseTo(60);
    expect(dialTurned(95, 270)).toBe(100);
    expect(dialTurned(5, -270)).toBe(0);
  });
  it("reads how far a song has come, within its length", () => {
    const at = Date.parse("2026-01-01T00:00:00Z");
    expect(elapsedOf("2026-01-01T00:00:00Z", 200, at + 42_000)).toBe(42);
    expect(elapsedOf("2026-01-01T00:00:00Z", 200, at + 900_000)).toBe(200);
    expect(elapsedOf("not a time", 200, at)).toBe(0);
    expect(elapsedOf(undefined, 200, at)).toBe(0);
  });
});
