import { describe, expect, it } from "vitest";
import { land, tones, type Spot } from "./mapBorders";

/** Songs strewn around a middle, the same every time. */
const group = (x: number, y: number, region: number, count = 12, wide = 60): Spot[] =>
  Array.from({ length: count }, (_, i) => ({
    x: x + wide * Math.cos(i * 2.4) * ((i + 1) / count),
    y: y + wide * Math.sin(i * 2.4) * ((i + 1) / count),
    region,
  }));

describe("land", () => {
  it("gives every spot to the area whose songs lie around it", () => {
    const spots = [...group(200, 200, 0), ...group(800, 200, 1), ...group(500, 800, 2)];
    const { owner } = land(spots, 3);
    for (const s of spots) expect(owner(s.x, s.y)).toBe(s.region);
    // Empty corners belong to someone as well: to whoever is nearest.
    expect(owner(0, 0)).toBe(0);
    expect(owner(1000, 0)).toBe(1);
    expect(owner(500, 1000)).toBe(2);
    // A place outside of the map counts as its rim.
    expect(owner(-300, 200)).toBe(0);
    expect(owner(1300, 200)).toBe(1);
  });

  it("draws the border between two groups halfway, from rim to rim", () => {
    const { lines, neighbours } = land([...group(250, 500, 0), ...group(750, 500, 1)], 2);
    expect(neighbours).toEqual([[0, 1]]);
    const within = lines.filter(([x1, y1, x2, y2]) => [x1, y1, x2, y2].every((v) => v >= 0 && v <= 1000));
    expect(within.length).toBeGreaterThan(50);
    for (const [x1, , x2] of within) {
      expect(Math.abs(x1 - 500)).toBeLessThan(40);
      expect(Math.abs(x2 - 500)).toBeLessThan(40);
    }
    // It runs on beyond the rim, above and below.
    expect(lines.some(([, , , y2]) => y2 < 0)).toBe(true);
    expect(lines.some(([, , , y2]) => y2 > 1000)).toBe(true);
  });

  it("lets three borders end where they meet", () => {
    const { lines } = land([...group(250, 250, 0), ...group(750, 250, 1), ...group(500, 800, 2)], 3);
    // Ends of lines that no other line shares: only those beyond the rim.
    const seen = new Map<string, number>();
    for (const [x1, y1, x2, y2] of lines) {
      for (const [x, y] of [[x1, y1], [x2, y2]]) {
        const key = `${x.toFixed(3)} ${y.toFixed(3)}`;
        seen.set(key, (seen.get(key) ?? 0) + 1);
      }
    }
    expect([...seen.values()].filter((n) => n === 3)).toHaveLength(1);
    const loose = [...seen].filter(([, n]) => n === 1).map(([key]) => key.split(" ").map(Number));
    for (const [x, y] of loose) {
      // The rim's own pieces start at the middle of a cell, hence the margin.
      expect(Math.min(x, y, 1000 - x, 1000 - y)).toBeLessThanOrEqual(0.001);
    }
  });

  it("scales with the map", () => {
    const { owner } = land([...group(25, 50, 0, 12, 6), ...group(75, 50, 1, 12, 6)], 2, 100);
    expect(owner(25, 50)).toBe(0);
    expect(owner(75, 50)).toBe(1);
  });

  it("has no borders with one area, and none with no songs", () => {
    expect(land(group(500, 500, 0), 1).lines).toEqual([]);
    const empty = land([], 0);
    expect(empty.lines).toEqual([]);
    expect(empty.neighbours).toEqual([]);
    expect(empty.owner(500, 500)).toBe(0);
  });

  it("stays quick with a large catalog", () => {
    const spots = Array.from({ length: 10 }, (_, r) =>
      group(150 + (r % 4) * 230, 170 + Math.floor(r / 4) * 320, r, 200, 110)).flat();
    const start = performance.now();
    const { neighbours } = land(spots, 10);
    expect(performance.now() - start).toBeLessThan(1500);
    expect(neighbours.length).toBeGreaterThan(9);
  });
});

describe("tones", () => {
  it("gives bordering areas different colours, with ten of them", () => {
    const spots = Array.from({ length: 10 }, (_, r) =>
      group(150 + (r % 4) * 230, 170 + Math.floor(r / 4) * 320, r)).flat();
    const { neighbours } = land(spots, 10);
    const out = tones(10, neighbours);
    expect(out).toHaveLength(10);
    for (const t of out) expect([0, 1, 2, 3, 4]).toContain(t);
    for (const [a, b] of neighbours) expect(out[a]).not.toBe(out[b]);
  });

  it("colours up to five areas in their own order", () => {
    expect(tones(5, [[0, 1], [1, 2], [3, 4]])).toEqual([0, 1, 2, 3, 4]);
  });

  it("copes with more borders than colours, and with borders of areas unknown to it", () => {
    const all = Array.from({ length: 7 }, (_, a) => Array.from({ length: 7 }, (_, b) => [a, b] as [number, number]))
      .flat().filter(([a, b]) => a < b);
    expect(tones(7, all)).toHaveLength(7);
    expect(tones(2, [[0, 9]])).toEqual([0, 1]);
    expect(tones(0, [])).toEqual([]);
  });
});
