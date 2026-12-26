/**
 * Small rules of the Jukebox dashboard (components/jukebox). Pure: wording,
 * the page layout of title strips, the record player's angles, queue times.
 */

import type { Track } from "../types";

// ── wording ────────────────────────────────────────────────────────────

export const many = (count: number, one: string, more = `${one}s`) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? one : more}`;

export const cap = (text: string) => (text ? text[0].toUpperCase() + text.slice(1) : text);

/** "3:07". */
export function time(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "42 min", "1 h 5 min": how long a set of songs lasts. */
export function long(seconds: number): string {
  // Rounded first, so that it never says "60 min".
  const minutes = Math.max(1, Math.round(seconds / 60));
  const [h, min] = [Math.floor(minutes / 60), minutes % 60];
  return [h && `${h} h`, min && `${min} min`].filter(Boolean).join(" ");
}

/** "9:27 PM" in the reader's own way of writing the time. */
export const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** The moment a Firestore timestamp stands for, in milliseconds; 0 when it is not one yet. */
export function millisOf(stamp: unknown): number {
  const at = stamp as { toMillis?: () => number } | null | undefined;
  return typeof at?.toMillis === "function" ? at.toMillis() : 0;
}

/** "just now", "12 min ago", "3 h ago", "yesterday", "5 days ago". */
export function ago(ms: number, now: number): string {
  const minutes = Math.round((now - ms) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.round(minutes / 60)} h ago`;
  if (minutes < 2880) return "yesterday";
  return `${Math.round(minutes / 1440)} days ago`;
}

/** A long title is set a size smaller, so that more of it fits. */
export const isLong = (title: string) => title.length > 25;

/** A hash that stays the same between visits: a song keeps its record label. */
export function hash(text: string): number {
  let h = 7;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return h;
}

// ── the queue ──────────────────────────────────────────────────────────

/**
 * A key for every place in the queue. The queue is a plain list in which a
 * song may stand twice, so the key is the link and which time it occurs.
 */
export function queueKeys(queue: readonly Pick<Track, "url">[]): string[] {
  const seen = new Map<string, number>();
  return queue.map(({ url }) => {
    const n = seen.get(url) ?? 0;
    seen.set(url, n + 1);
    return `${url}#${n}`;
  });
}

/**
 * Seconds until each song of the queue starts, and (last) until it ends.
 * `left` is what remains of the playing song. A song of unknown length
 * counts as nothing, so the times after it are the earliest possible.
 */
export function startsIn(queue: readonly Pick<Track, "duration">[], left: number): number[] {
  const out = [Math.max(0, left)];
  for (const { duration } of queue) out.push(out[out.length - 1] + Math.max(0, duration || 0));
  return out;
}

/** The list with one item moved from a place to another. */
export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  if (from < 0 || from >= next.length) return next;
  const [item] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(next.length, to)), 0, item);
  return next;
}

/** A fair shuffle (Fisher–Yates). `random` gives numbers from 0 up to 1. */
export function shuffled<T>(list: readonly T[], random: () => number = Math.random): T[] {
  const next = [...list];
  for (let i = next.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [next[i], next[j]] = [next[j], next[i]];
  }
  return next;
}

/**
 * The queue as it is now, put back in the order it had. For undoing a new
 * order: a song that has started or was removed since is not brought back,
 * and one that somebody added since keeps its place at the end.
 */
export function reordered<T extends { url: string }>(before: readonly T[], now: readonly T[]): T[] {
  const left = [...now];
  const back: T[] = [];
  for (const { url } of before) {
    const i = left.findIndex((t) => t.url === url);
    if (i >= 0) back.push(...left.splice(i, 1));
  }
  return [...back, ...left];
}

/**
 * The queue without the songs that an Undo takes back: for each one, its
 * last occurrence with that link is removed. Songs that have gone already
 * (played, or removed by someone else) are left alone.
 */
export function without(queue: readonly Track[], urls: readonly string[]): Track[] {
  const next = [...queue];
  for (const url of urls) {
    const at = next.map((t) => t.url).lastIndexOf(url);
    if (at >= 0) next.splice(at, 1);
  }
  return next;
}

// ── pages of title strips ──────────────────────────────────────────────

/** No I or O, as on the real machines: they read as 1 and 0. */
export const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ";

/** The code of the strip at a place, counted down the columns: A1, A2 … B1. */
export const code = (i: number, rows: number) =>
  (LETTERS[Math.floor(i / rows)] ?? "") + ((i % rows) + 1);

export interface Shape {
  cols: number;
  rows: number;
}

/**
 * How a list is laid out: the whole catalog and long answers as a dense
 * wall, everything else as fewer, larger strips.
 */
export function shapeOf(kind: string, count: number, cols: number): Shape {
  if (kind !== "all" && count <= 16) return { cols: 2, rows: Math.max(4, Math.ceil(count / 2)) };
  if (kind === "might") return { cols: 2, rows: 6 };
  return { cols, rows: 8 };
}

export function pagesOf(kind: string, count: number, cols: number): number {
  const shape = shapeOf(kind, count, cols);
  return Math.max(1, Math.ceil(count / (shape.cols * shape.rows)));
}

// ── the record player ──────────────────────────────────────────────────

const DEGREES = 180 / Math.PI;

/** The angle, in degrees, of a point seen from a centre. */
export const angleAt = (x: number, y: number, cx: number, cy: number) =>
  Math.atan2(y - cy, x - cx) * DEGREES;

/** The shorter way round from one angle to another: -180 … 180. */
export const shortTurn = (degrees: number) => ((((degrees + 540) % 360) + 360) % 360) - 180;

/** The tonearm sweeps this far over the record as a song goes by. */
export const ARM_SWEEP = 26;
/** Where it rests, off the record. */
export const ARM_REST = 10;
/** Lifted further out than this, it is off the record: the music pauses. */
export const ARM_OFF = 4;
const ARM_MOST = 12;

/** Where the arm stands for a share (0 … 1) of the song played. */
export const armAt = (done: number) => -Math.max(0, Math.min(1, done)) * ARM_SWEEP;

/** What holding the arm at an angle means. */
export function armHeld(turn: number): { arm: number; off: boolean; done: number } {
  const arm = Math.max(-ARM_SWEEP, Math.min(ARM_MOST, turn));
  return { arm, off: arm > ARM_OFF, done: Math.max(0, Math.min(1, -arm / ARM_SWEEP)) };
}

/** Seconds of the song in one turn of the record by hand. */
export const LAP = 15;
/** One cannot turn into the last seconds: the song would end under the hand. */
export const TAIL = 3;

/**
 * Turning the record by hand: the turn so far (degrees, forwards is
 * positive) with some more added, kept between the song's start and end.
 */
export function recordTurn(sum: number, more: number, from: number, length: number): number {
  const least = (-from / LAP) * 360;
  const most = ((Math.max(0, length - TAIL) - from) / LAP) * 360;
  return Math.max(Math.min(least, 0), Math.min(Math.max(most, 0), sum + more));
}

/** The place in the song that a turn of the record leads to, in seconds. */
export const recordSeconds = (from: number, sum: number) => from + (sum / 360) * LAP;

/** A dial with 270 degrees of travel, from 0 to 100. */
export const DIAL_TRAVEL = 270;
export const dialTurned = (value: number, degrees: number) =>
  Math.max(0, Math.min(100, value + (degrees / DIAL_TRAVEL) * 100));
export const DIAL_KEYS: Record<string, number> = {
  ArrowUp: 5, ArrowRight: 5, ArrowDown: -5, ArrowLeft: -5,
  PageUp: 20, PageDown: -20, Home: -100, End: 100,
};

// ── what is playing ────────────────────────────────────────────────────

/** Seconds of the playing song gone by, from when the bot says it began. */
export function elapsedOf(startedAt: string | undefined, length: number, now: number): number {
  const began = startedAt ? new Date(startedAt).getTime() : NaN;
  if (!Number.isFinite(began)) return 0;
  const gone = Math.floor((now - began) / 1000);
  return Math.max(0, length > 0 ? Math.min(gone, length) : gone);
}
