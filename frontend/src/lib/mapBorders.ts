/**
 * The lines between the areas of the song map, and a colour for each area.
 *
 * Every spot of the map belongs to the area whose songs lie thickest around
 * it; a line runs wherever two areas are equally thick. Pure: worked out
 * once from the songs' places, in the map's own units (0 … size).
 */

export interface Spot {
  x: number;
  y: number;
  region: number;
}

export type Segment = [number, number, number, number];

export interface Land {
  /** Pieces of border, each [x1, y1, x2, y2]. Those on the rim run on outwards. */
  lines: Segment[];
  /** The area a place belongs to. */
  owner: (x: number, y: number) => number;
  /** Pairs of areas that share a border, the lower number first. */
  neighbours: [number, number][];
}

const GRID = 110;
/** How far a song counts as "around": about a twentieth of the map. */
const NEAR = 46;
/** A faint, wide pull, so that empty corners still belong to someone. */
const WIDE = 150;
const WIDE_SHARE = 0.02;

function blurred(grid: Float64Array, n: number, sigma: number): Float64Array {
  const reach = Math.max(1, Math.ceil(sigma * 3));
  const weights = Array.from({ length: reach * 2 + 1 }, (_, i) =>
    Math.exp(-((i - reach) ** 2) / (2 * sigma * sigma)));
  const pass = (from: Float64Array, stride: number, other: number) => {
    const to = new Float64Array(from.length);
    for (let line = 0; line < n; line++) {
      for (let at = 0; at < n; at++) {
        let sum = 0;
        const low = Math.max(0, at - reach);
        const high = Math.min(n - 1, at + reach);
        for (let k = low; k <= high; k++) sum += from[line * other + k * stride] * weights[k - at + reach];
        to[line * other + at * stride] = sum;
      }
    }
    return to;
  };
  return pass(pass(grid, 1, n), n, 1);
}

export function land(spots: readonly Spot[], regions: number, size = 1000): Land {
  const n = GRID + 1;
  const step = size / GRID;
  const cell = (v: number) => Math.max(0, Math.min(GRID, Math.round(v / step)));
  // Songs are counted into the grid and the counts spread out: the same
  // picture as summing a bell around each song, at a cost that does not
  // grow with the number of songs times the number of cells.
  const fields = Array.from({ length: Math.max(1, regions) }, (_, region) => {
    const counts = new Float64Array(n * n);
    for (const s of spots) if (s.region === region) counts[cell(s.y) * n + cell(s.x)] += 1;
    const near = blurred(counts, n, NEAR / step);
    const wide = blurred(counts, n, WIDE / step);
    for (let k = 0; k < near.length; k++) near[k] += WIDE_SHARE * wide[k];
    return near;
  });

  const own = new Uint8Array(n * n);
  for (let k = 0; k < own.length; k++) {
    let best = 0;
    for (let r = 1; r < fields.length; r++) if (fields[r][k] > fields[best][k]) best = r;
    own[k] = best;
  }

  const lines: Segment[] = [];
  const pairs = new Set<string>();
  const level = (r: number, k: number) => Math.log(fields[r][k] + 1e-12);
  for (let j = 0; j < GRID; j++) {
    for (let i = 0; i < GRID; i++) {
      const corners: [number, number][] = [[i, j], [i + 1, j], [i + 1, j + 1], [i, j + 1]];
      const at = corners.map(([x, y]) => y * n + x);
      const owners = [...new Set(at.map((k) => own[k]))];
      if (owners.length < 2) continue;
      if (owners.length > 2) {
        // Three areas meet in here. Each border comes in through a side of
        // the cell and ends where they meet, instead of running on past it.
        const cuts: [number, number][] = [];
        for (let e = 0; e < 4; e++) {
          const next = (e + 1) % 4;
          const [p, q] = [own[at[e]], own[at[next]]];
          if (p === q) continue;
          const [from, to] = [at[e], at[next]].map((k) => level(p, k) - level(q, k));
          const t = from === to ? 0.5 : from / (from - to);
          cuts.push([
            (corners[e][0] + (corners[next][0] - corners[e][0]) * t) * step,
            (corners[e][1] + (corners[next][1] - corners[e][1]) * t) * step,
          ]);
          pairs.add(`${Math.min(p, q)}-${Math.max(p, q)}`);
        }
        const x = cuts.reduce((sum, c) => sum + c[0], 0) / cuts.length;
        const y = cuts.reduce((sum, c) => sum + c[1], 0) / cuts.length;
        for (const [fromX, fromY] of cuts) lines.push([fromX, fromY, x, y]);
        continue;
      }
      for (let p = 0; p < owners.length; p++) {
        for (let q = p + 1; q < owners.length; q++) {
          const a = Math.min(owners[p], owners[q]);
          const b = Math.max(owners[p], owners[q]);
          const v = at.map((k) => level(a, k) - level(b, k));
          const cuts: [number, number][] = [];
          for (let e = 0; e < 4; e++) {
            const next = (e + 1) % 4;
            if (v[e] > 0 === v[next] > 0) continue;
            const t = v[e] / (v[e] - v[next]);
            cuts.push([
              (corners[e][0] + (corners[next][0] - corners[e][0]) * t) * step,
              (corners[e][1] + (corners[next][1] - corners[e][1]) * t) * step,
            ]);
          }
          if (cuts.length !== 2) continue;
          lines.push([cuts[0][0], cuts[0][1], cuts[1][0], cuts[1][1]]);
          pairs.add(`${a}-${b}`);
        }
      }
    }
  }

  // Where a border meets the rim it runs on outwards, so that it still
  // reaches the frame when the map is drawn with room around it.
  const far = size * 0.9;
  for (let i = 0; i < GRID; i++) {
    const middle = (i + 0.5) * step;
    const rim: [number, number, Segment][] = [
      [i, i + 1, [middle, 0, middle, -far]],
      [GRID * n + i, GRID * n + i + 1, [middle, size, middle, size + far]],
      [i * n, (i + 1) * n, [0, middle, -far, middle]],
      [i * n + GRID, (i + 1) * n + GRID, [size, middle, size + far, middle]],
    ];
    for (const [k, next, segment] of rim) {
      if (own[k] === own[next]) continue;
      lines.push(segment);
      pairs.add(`${Math.min(own[k], own[next])}-${Math.max(own[k], own[next])}`);
    }
  }

  return {
    lines,
    owner: (x, y) => own[cell(y) * n + cell(x)],
    neighbours: [...pairs].map((p) => p.split("-").map(Number) as [number, number]),
  };
}

/**
 * A colour (0 … colours-1) for each area, such that two areas sharing a
 * border never get the same one where that can be helped. The first areas
 * keep their own number, so a map of five areas is coloured 0 to 4 in order.
 */
export function tones(regions: number, neighbours: readonly [number, number][], colours = 5): number[] {
  const beside = Array.from({ length: regions }, () => new Set<number>());
  for (const [a, b] of neighbours) {
    if (a >= regions || b >= regions) continue;
    beside[a].add(b);
    beside[b].add(a);
  }
  const out: number[] = [];
  for (let r = 0; r < regions; r++) {
    const taken = new Set([...beside[r]].filter((o) => o < r).map((o) => out[o]));
    let pick = r % colours;
    for (let tries = 0; tries < colours && taken.has(pick); tries++) pick = (pick + 1) % colours;
    out.push(pick);
  }
  return out;
}
