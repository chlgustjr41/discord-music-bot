import type { Land } from "../../lib/mapBorders";
import type { MapRegion, MapSong } from "../../lib/songMap";
import { AREA_COLOURS, NO_AREA } from "./parts";

/**
 * Drawing the map of songs. `layOut` works out where everything goes for one
 * view of one scene; `paint` puts it on the canvas. They are apart because a
 * light passing over the map repaints many times without anything moving.
 */

/** What a search, "What we play" or an area lights up. */
export interface Shine {
  /** Another key is another question: the light passes over the map again. */
  key: string;
  matches: Set<number>;
  /** A similar song -> the song that it is like. */
  similar: Map<number, number>;
}

/** Everything there is to draw. Songs go by their place in the list; -1 is none. */
export interface Scene {
  songs: MapSong[];
  regions: MapRegion[];
  areas: string[];
  /** The colour (0 … 4) of each area. */
  tones: number[];
  land: Land;
  plays: Map<number, number>;
  shine: Shine | null;
  chosen: number;
  point: number;
  now: number;
  live: boolean;
  phone: boolean;
  /** How it looks; the Jukebox's own look when there is none. */
  style?: MapStyle;
}

/** How far one is zoomed in (1 = the whole map) and where the map's corner lies. */
export interface View {
  k: number;
  x: number;
  y: number;
}

export type Box = [left: number, top: number, right: number, bottom: number];

/** The look of the map, for one size of screen. */
export interface MapStyle {
  /** The songs of each area colour, and those of none. */
  dots: string[];
  noDot: string;
  /** The same for the areas' names. */
  signs: string[];
  noSign: string;
  /** Area names while something else is looked at. */
  quietSign: string;
  dim: string;
  words: string;
  /** Around words, so that they stand clear of what lies under them. */
  halo: string;
  /** Around the songs that were found, and the one looked at. */
  mark: string;
  line: string;
  /** The playing song's name, the ring around it, and its glow ("" for none). */
  now: string;
  ring: string;
  glow: string;
  /** Songs look like little records. */
  hole: boolean;
  /** A new answer passes over the map as a light. */
  light: boolean;
  dot: number;
  nameFont: string;
  /** Half a name's height, and its baseline from the top. */
  nameHalf: number;
  nameBase: number;
  signFont: string;
  signHalf: number;
  /** Room left free of songs at the sides, the top and the bottom; and of names at the bottom. */
  edge: { side: number; top: number; low: number; foot: number };
  /** Where buttons lie over the map: no names there. */
  corners: (W: number, H: number, k: number) => Box[];
}

interface Laid {
  pos: [number, number][];
  radius: number[];
  near: Set<number>;
  names: { index: number; rank: number; text: string; box: Box }[];
  signs: { area: number; x: number; y: number; half: number; tall: number }[];
}

const WHOLE = 1000;
const HANDS = '"Barlow Condensed", "Noto Sans KR", "Noto Sans JP", sans-serif';
export const MAP_FONT = '600 20px "Barlow Condensed"';

const jukebox = (phone: boolean): MapStyle => ({
  dots: AREA_COLOURS, noDot: NO_AREA,
  // Magenta and purple are a little lighter than their dots, to be read.
  signs: ["#b6b4dc", "#ee5fd6", "#9a94ff", "#ffd93d", "#ff6b6b"], noSign: "#a9abc9", quietSign: "#8c8cb0",
  dim: "#45475f", words: "#e2e0f0", halo: "#13151c", mark: "#1df5c0", line: "#7f7fae",
  now: "#1df5c0", ring: "#e2e0f0", glow: "rgba(108,99,255,.42)",
  hole: true, light: true, dot: 4.6,
  nameFont: `600 ${phone ? 15 : 17}px ${HANDS}`, nameHalf: 9, nameBase: 15,
  signFont: `600 ${phone ? 17 : 24}px ${HANDS}`, signHalf: phone ? 11 : 15,
  edge: phone ? { side: 34, top: 26, low: 78, foot: 62 } : { side: 34, top: 74, low: 34, foot: 4 },
  corners: phone
    ? (W, H) => [[W - 160, H - 70, W, H]]
    : (W, H) => [[W - 62, H - 150, W, H], [0, 0, 172, 59]],
});
const JUKEBOX = { wide: jukebox(false), phone: jukebox(true) };
export const styleOf = (scene: Pick<Scene, "style" | "phone">): MapStyle =>
  scene.style ?? (scene.phone ? JUKEBOX.phone : JUKEBOX.wide);

/** The light takes this long to cross the map and draw its lines. */
export const SHINE_MS = 1350;
/** More song names than this are never looked at: there is no room for them. */
const NAMES_TRIED = 300;

/** The closest zoom: closer the more songs there are. */
export const mostZoom = (songs: number) => Math.max(5, Math.min(14, Math.sqrt(songs / 12)));

/** From the map's own units to the canvas. */
export function placer(view: View, W: number, H: number, { edge: { side, top, low } }: MapStyle) {
  return (x: number, y: number): [number, number] => [
    (side + (x / WHOLE) * (W - side * 2)) * view.k + view.x,
    (top + (y / WHOLE) * (H - top - low)) * view.k + view.y,
  ];
}

const cross = (a: Box, b: Box) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

/** Counts points inside a box at a cost that does not grow with their number. */
function counter(points: [number, number][], W: number, H: number) {
  const cell = 4;
  const nx = Math.ceil(W / cell) + 1;
  const ny = Math.ceil(H / cell) + 1;
  const sums = new Uint32Array((nx + 1) * (ny + 1));
  for (const [x, y] of points) {
    if (x < 0 || y < 0 || x > W || y > H) continue;
    sums[(Math.floor(y / cell) + 1) * (nx + 1) + Math.floor(x / cell) + 1] += 1;
  }
  for (let j = 1; j <= ny; j++) {
    for (let i = 1; i <= nx; i++) {
      sums[j * (nx + 1) + i] +=
        sums[(j - 1) * (nx + 1) + i] + sums[j * (nx + 1) + i - 1] - sums[(j - 1) * (nx + 1) + i - 1];
    }
  }
  const at = (v: number, most: number) => Math.max(0, Math.min(most, Math.round(v / cell)));
  return (l: number, t: number, r: number, b: number) => {
    const [i0, i1, j0, j1] = [at(l, nx), at(r, nx), at(t, ny) * (nx + 1), at(b, ny) * (nx + 1)];
    return sums[j1 + i1] - sums[j0 + i1] - sums[j1 + i0] + sums[j0 + i0];
  };
}

export function layOut(g: CanvasRenderingContext2D, scene: Scene, view: View, W: number, H: number): Laid {
  const { songs, regions, areas, land, plays, shine, chosen, point, now, live, phone } = scene;
  const style = styleOf(scene);
  const corners = style.corners(W, H, view.k);
  const place = placer(view, W, H, style);
  const pos = songs.map((s) => place(s.x, s.y));
  const focus = chosen >= 0 ? chosen : point;
  const near = new Set(focus >= 0 ? songs[focus].closest.slice(0, 6).map((c) => c.index) : []);
  // Many songs are drawn smaller, or they would run into one another.
  const small = style.dot * Math.max(0.6, Math.min(1, Math.sqrt(260 / songs.length)));
  const swell = Math.min(2, Math.sqrt(view.k));
  const radius = songs.map((_, i) => (small + Math.min(9, Math.sqrt(plays.get(i) ?? 0) * 1.5)) * swell);
  const apart = !!shine || focus >= 0;
  const close = view.k > Math.min(mostZoom(songs.length) * 0.6, 2.2 * Math.max(1, Math.sqrt(songs.length / 260)));

  // Song names find their spots first; area names then keep clear of them.
  const rankOf = (i: number) =>
    i === focus ? 0 : i === now ? 1 : near.has(i) ? 2 : shine?.matches.has(i) ? 3
    : shine?.similar.has(i) ? 5 : close && !apart ? 6 : 9;
  const ranked: [rank: number, index: number][] = [];
  pos.forEach(([X, Y], i) => {
    if (X > -20 && Y > -20 && X < W + 20 && Y < H + 20) ranked.push([rankOf(i), i]);
  });
  ranked.sort((a, b) => a[0] - b[0] || (plays.get(b[1]) ?? 0) - (plays.get(a[1]) ?? 0));
  const block = ranked.filter(([rank]) => !apart || rank < 9).map(([, i]) => i);
  const names: Laid["names"] = [];
  const half = style.nameHalf;
  g.font = style.nameFont;
  for (const [rank, i] of ranked.slice(0, NAMES_TRIED)) {
    if (rank > 8 || (phone && names.length >= 6)) break;
    const [X, Y] = pos[i];
    const r = radius[i];
    const { title } = songs[i].track;
    const text = title.length > 24 ? `${title.slice(0, 23)}…` : title;
    const w = g.measureText(text).width;
    const off = i === now ? (live ? 18 : 13) : 8;
    const up = r + off + half - 1;
    const spots = ([[X + r + off, Y], [X - r - off - w, Y], [X - w / 2, Y - up], [X - w / 2, Y + up]] as const)
      .map(([x, y]): Box => [x, y - half, x + w, y + half])
      .filter((b) => b[0] > 4 && b[2] < W - 4 && b[1] > 2 && b[3] < H - Math.max(2, style.edge.foot - 2) &&
        !corners.some((c) => cross(b, c)));
    const box = spots.find((b) =>
      !names.some((n) => cross(b, n.box)) &&
      !block.some((o) => {
        const [px, py] = pos[o];
        const pr = radius[o] + 2;
        return o !== i && px + pr > b[0] && px - pr < b[2] && py + pr > b[1] && py - pr < b[3];
      })) ?? (rank < 2 ? spots[0] : undefined);
    if (box) names.push({ index: i, rank, text, box });
  }

  // Where each area's name could stand: by its middle, or by the middle of
  // what one sees of it. At least the area that one is in is always named.
  let homes: [area: number, x: number, y: number][] = [];
  if (view.k <= 1.02) homes = regions.map((r, i) => [i, ...place(r.x, r.y)]);
  else {
    const seen = regions.map(() => [0, 0, 0]);
    songs.forEach((s, i) => {
      const [X, Y] = pos[i];
      const sum = seen[s.region];
      if (!sum || X <= 0 || Y <= 0 || X >= W || Y >= H) return;
      sum[0] += X;
      sum[1] += Y;
      sum[2] += 1;
    });
    seen.forEach(([x, y, n], i) => n && homes.push([i, x / n, y / n]));
    if (!homes.length && regions.length) {
      const far = regions.map((r, i) => {
        const [x, y] = place(r.x, r.y);
        return [i, Math.hypot(x - W / 2, y - H / 2)];
      });
      homes = [[far.sort((a, b) => a[1] - b[1])[0][0], W / 2, H / 2]];
    }
  }
  const [ox, oy] = place(0, 0);
  const [ex, ey] = place(WHOLE, WHOLE);
  const owner = (X: number, Y: number) =>
    land.owner(((X - ox) / (ex - ox)) * WHOLE, ((Y - oy) / (ey - oy)) * WHOLE);
  const dots = counter(pos, W, H);
  const avoid = !!shine || chosen >= 0;
  const [farY, farX] = avoid ? [60, 60] : [150, 120];
  const tall = style.signHalf;
  const signs: Laid["signs"] = [];
  g.font = style.signFont;
  for (const [area, x, y] of homes) {
    if (!areas[area]) continue;
    const half = g.measureText(areas[area]).width / 2 + 6;
    let low = Infinity;
    let best: [number, number] = [x, y];
    for (let dy = -farY; dy <= farY; dy += 10) {
      for (let dx = -farX; dx <= farX; dx += 20) {
        const X = Math.max(half + 4, Math.min(W - half - 4, x + dx));
        const Y = Math.max(tall + 4, Math.min(H - tall - style.edge.foot, y + dy));
        let cost = Math.hypot(dx * 0.7, dy) / (phone ? 4 : 8);
        for (const q of [-1, -0.5, 0, 0.5, 1]) {
          if (owner(X + q * half, Y - tall) !== area) cost += 14;
          if (owner(X + q * half, Y + tall) !== area) cost += 14;
        }
        cost += 9 * dots(X - half - 5, Y - tall - 5, X + half + 5, Y + tall + 5);
        for (const s of signs) {
          if (Math.abs(s.x - X) < s.half + half && Math.abs(s.y - Y) < tall * 2 + 2) cost += 60;
        }
        for (const c of corners) if (cross([X - half, Y - tall, X + half, Y + tall], c)) cost += 60;
        // What comes now only adds to it, and takes longer to work out.
        if (cost >= low) continue;
        const box: Box = [X - half, Y - tall - 5, X + half, Y + tall + 5];
        for (const n of names) if (cross(box, n.box)) cost += 80;
        if (avoid) {
          for (const i of block) {
            if (Math.abs(pos[i][0] - X) < half + radius[i] + 2 && Math.abs(pos[i][1] - Y) < tall + radius[i] + 6) cost += 80;
            if (cost >= low) break;
          }
        }
        if (cost < low) {
          low = cost;
          best = [X, Y];
        }
      }
    }
    if (!(avoid && low > 70)) signs.push({ area, x: best[0], y: best[1], half, tall });
  }
  return { pos, radius, near, names, signs };
}

const TURN = Math.PI * 2;

/** `t`: milliseconds since the light set off. */
export function paint(
  g: CanvasRenderingContext2D, scene: Scene, laid: Laid, view: View, W: number, H: number, t: number,
): void {
  const { songs, areas, tones, land, shine, chosen, point, now, live } = scene;
  const style = styleOf(scene);
  const { pos, radius, near, names, signs } = laid;
  const place = placer(view, W, H, style);
  const focus = chosen >= 0 ? chosen : point;
  const calm = !shine && chosen < 0;
  const grow = Math.max(0, Math.min(1, (t - 750) / 550));
  const hot = (i: number) => !!shine?.matches.has(i) && t > (pos[i][0] / W) * 700;
  const disc = (X: number, Y: number, r: number) => {
    g.beginPath();
    g.arc(X, Y, r, 0, TURN);
  };
  const link = (a: number, b: number, share = 1) => {
    const [x, y] = pos[a];
    g.moveTo(x, y);
    g.lineTo(x + (pos[b][0] - x) * share, y + (pos[b][1] - y) * share);
  };

  g.clearRect(0, 0, W, H);
  g.lineCap = "round";
  g.lineJoin = "round";
  g.textAlign = "center";

  g.globalAlpha = shine || focus >= 0 ? 0.45 : 0.85;
  g.strokeStyle = style.line;
  g.lineWidth = 2;
  g.beginPath();
  for (const [x1, y1, x2, y2] of land.lines) {
    g.moveTo(...place(x1, y1));
    g.lineTo(...place(x2, y2));
  }
  g.stroke();

  g.font = style.signFont;
  if (!calm || focus >= 0) {
    // Behind the songs, and quiet: the songs are the answer.
    g.globalAlpha = focus >= 0 ? 0.4 : 0.8;
    g.fillStyle = style.quietSign;
    for (const s of signs) g.fillText(areas[s.area], s.x, s.y + s.tall / 2);
  }

  g.strokeStyle = style.words;
  if (shine && grow > 0) {
    g.globalAlpha = focus >= 0 ? 0.12 : 0.5;
    g.lineWidth = 1.5;
    g.beginPath();
    for (const [i, because] of shine.similar) link(because, i, grow);
    g.stroke();
  }
  if (focus >= 0) {
    g.globalAlpha = 0.9;
    g.lineWidth = 2;
    g.beginPath();
    for (const i of near) link(focus, i);
    g.stroke();
  }

  g.globalAlpha = 1;
  const dim = !!shine || focus >= 0;
  // Songs that stand out are drawn last, so that nothing covers them.
  const drawn: [order: number, index: number][] = [];
  pos.forEach(([X, Y], i) => {
    if (X < -20 || Y < -20 || X > W + 20 || Y > H + 20) return;
    drawn.push([i === focus ? 4 : i === now ? 3 : hot(i) ? 2
      : near.has(i) || (grow >= 1 && !!shine?.similar.has(i)) ? 1 : 0, i]);
  });
  drawn.sort((a, b) => a[0] - b[0]);
  for (const [order, i] of drawn) {
    const [X, Y] = pos[i];
    const r = radius[i];
    if (i === now) {
      if (live && style.glow) {
        g.fillStyle = style.glow;
        disc(X, Y, r + 13);
        g.fill();
      }
      g.strokeStyle = style.ring;
      g.lineWidth = 3;
      disc(X, Y, r + 6);
      g.stroke();
    }
    g.fillStyle = dim && !order ? style.dim : style.dots[tones[songs[i].region]] ?? style.noDot;
    disc(X, Y, r);
    g.fill();
    if (style.hole) {
      g.fillStyle = style.halo;
      disc(X, Y, r * 0.3);
      g.fill();
    }
    if (i === focus || hot(i)) {
      g.strokeStyle = style.mark;
      g.lineWidth = 3;
      disc(X, Y, r + 3.5);
      g.stroke();
    } else if (order === 1) {
      g.strokeStyle = style.words;
      g.lineWidth = 1.5;
      disc(X, Y, r + 3);
      g.stroke();
    }
  }

  g.strokeStyle = style.halo;
  if (calm && focus < 0) {
    g.lineWidth = 6;
    for (const s of signs) {
      g.strokeText(areas[s.area], s.x, s.y + s.tall / 2);
      g.fillStyle = style.signs[tones[s.area]] ?? style.noSign;
      g.fillText(areas[s.area], s.x, s.y + s.tall / 2);
    }
  }
  g.textAlign = "left";
  g.font = style.nameFont;
  g.lineWidth = 4;
  for (const { index, rank, text, box } of names) {
    if ((rank === 3 && !hot(index)) || (rank === 5 && grow < 1)) continue;
    g.strokeText(text, box[0], box[1] + style.nameBase);
    g.fillStyle = rank === 1 ? style.now : style.words;
    g.fillText(text, box[0], box[1] + style.nameBase);
  }
}
