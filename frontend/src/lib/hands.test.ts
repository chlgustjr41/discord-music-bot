import { describe, expect, it } from "vitest";
import {
  LONGEST, aimedAt, fromWire, lengthOf, lineOf, nth, standsAt, toWire, type Line, type Signal,
} from "./hands";

const disc: Signal = {
  kind: "disc", tab: "abc", turn: 3, done: false, zone: "crate", x: 0.25, y: -1, to: 2, from: -1,
  song: { title: "Song", artist: "Someone", url: "https://youtu.be/x", thumbnail: "" },
};

describe("what a hand tells the others", () => {
  it.each<Signal>([
    disc,
    { kind: "dial", tab: "abc", turn: 1, done: false, value: 40 },
    { kind: "arm", tab: "abc", turn: 2, done: true, value: 0.5, arm: 30 },
    { kind: "arm", tab: "abc", turn: 2, done: true, value: 0.5, arm: -1 },
  ])("arrives as it was sent: $kind", (signal) => {
    expect(fromWire(toWire(signal))).toEqual(signal);
  });

  it("keeps within the bounds of the rules, whatever a song is called", () => {
    const wire = toWire({ ...disc, song: { title: "t".repeat(999), artist: "a".repeat(999), url: "u".repeat(9999), thumbnail: "p".repeat(9999) } });
    expect((wire.title as string).length).toBe(LONGEST.title);
    expect((wire.artist as string).length).toBe(LONGEST.artist);
    expect([wire.url, wire.thumbnail]).toEqual(["", ""]);
  });

  it.each([
    undefined, {}, { kind: "disc" }, { ...toWire(disc), kind: "cursor" }, { ...toWire(disc), zone: "elsewhere" }, { ...toWire(disc), zone: 1 },
    { ...toWire(disc), x: "1" }, { ...toWire(disc), to: NaN }, { ...toWire(disc), tab: "" }, { ...toWire(disc), turn: null },
    { kind: "dial", tab: "a", turn: 1, value: "loud" },
  ])("believes nothing that is not one: %j", (data) => {
    expect(fromWire(data as Record<string, unknown>)).toBeNull();
  });

  it("brings numbers from outside back to where they can be", () => {
    expect(fromWire({ kind: "dial", tab: "a", turn: 1, value: 900 })).toMatchObject({ value: 100 });
    expect(fromWire({ ...toWire(disc), x: -40, to: 1e9, from: -7 })).toMatchObject({ x: -1, to: 5000, from: -1 });
  });
});

describe("the line of records", () => {
  it("shows all of them while there is room, and lets it run on when there is not", () => {
    expect(lineOf(3, 480, 18, null).w).toBe(38);
    const many = lineOf(100, 480, 18, null);
    expect(many.w).toBe(18);
    expect(lengthOf(many)).toBe(1800);
  });

  it("holds a place open", () => {
    const line: Line = { count: 4, w: 20, gap: 46, to: 2 };
    expect([0, 1, 2, 3].map((i) => standsAt(line, i))).toEqual([0, 20, 86, 106]);
    expect(lengthOf(line)).toBe(126);
    expect(lengthOf({ ...line, to: 4 })).toBe(126);
  });

  it("never sends the open place back and forth while the hand stays", () => {
    for (let u = -10; u < 200; u += 1) {
      let to: number | null = null;
      const line = (): Line => ({ count: 6, w: 20, gap: 46, to });
      to = aimedAt(line(), u);
      const first = to;
      for (let i = 0; i < 4; i++) to = aimedAt(line(), u);
      expect(to).toBe(first);
    }
  });

  it("reaches every place, from both sides", () => {
    const walk = (from: number, step: number) => {
      const seen = new Set<number>();
      let to: number | null = null;
      for (let u = from; u >= -20 && u <= 220; u += step) {
        to = aimedAt({ count: 6, w: 20, gap: 46, to }, u);
        seen.add(to);
      }
      return [...seen].sort();
    };
    expect(walk(-20, 1)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(walk(220, -1)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("counts like people do", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111, 112].map(nth)).toEqual(
      ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "101st", "111th", "112th"]);
  });
});
