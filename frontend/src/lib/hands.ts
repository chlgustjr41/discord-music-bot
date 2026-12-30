/**
 * What one person's hand is doing on the record player, as everyone else sees
 * it: a record held over it, the volume dial or the arm being moved.
 *
 * Only what is under way travels like this, in one small document for each
 * person (`presence/{code}/hands/{id}`), gone when the hand lets go. What came
 * of it is in the session itself, as always. Anybody with the page open can
 * write one, so nothing in it is believed: it is cut to size here, and the
 * picture still goes through the allowlist in lib/artwork.ts.
 *
 * Free of Firebase, like lib/presence.ts: hooks/useHands.ts has the I/O.
 */

/** The record as it lies in the hand. */
export interface HeldSong {
  title: string;
  artist: string;
  url: string;
  thumbnail: string;
}

export interface DiscMove {
  kind: "disc";
  song: HeldSong;
  /** Over the player, or over the queue that rolls out of it. A song of the
   *  queue also while it is moved within its list, or held over neither. */
  zone: "record" | "crate" | "list" | "out";
  /** From the middle of the record (0) to the edges of the player (-1 and 1). */
  x: number;
  y: number;
  /** Its place in the queue, without the song itself. */
  to: number;
  /** Where in the queue it was taken from; -1 for a song from elsewhere. */
  from: number;
}
export interface DialMove {
  kind: "dial";
  /** 0 … 100 */
  value: number;
}
export interface ArmMove {
  kind: "arm";
  /** The share of the song it points at. */
  value: number;
  /** The arm's angle, when it is the arm that is held; -1 otherwise. */
  arm: number;
}
export type Move = DiscMove | DialMove | ArmMove;

/** One message about a movement. */
export type Signal = Move & {
  /** Which page it came from: a person may have two of them open. */
  tab: string;
  /** Another number for each movement of that page. */
  turn: number;
  /** The hand has let go, here. */
  done: boolean;
};

/** The same bounds as in firestore.rules. */
export const LONGEST = { title: 300, artist: 300, url: 2048, thumbnail: 2048, tab: 16 } as const;
export const MOST_PLACES = 5000;

/** At most this often: a glide between two of them looks like one movement. */
export const SEND_MS = 180;
/** A hand that rests says so, or it would be taken for gone. */
export const STILL_MS = 2000;
/** Not heard of for this long: its page was closed, or lost its connection. */
export const LOST_MS = 6000;
/** What was let go stays said for as long as the session needs to tell the rest. */
export const AFTER_MS = 1500;

const text = (value: unknown, most: number) => (typeof value === "string" ? value.slice(0, most) : "");
const within = (value: unknown, low: number, high: number): number | null =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(low, Math.min(high, value)) : null;
const place = (value: unknown, low: number) => {
  const n = within(value, low, MOST_PLACES);
  return n === null ? null : Math.round(n);
};
const short = (value: number) => Math.round(value * 1000) / 1000;

/** The document for a signal, without its time. */
export function toWire(signal: Signal): Record<string, string | number | boolean> {
  const { kind, tab, turn, done } = signal;
  const base = { kind, tab: tab.slice(0, LONGEST.tab), turn, done };
  if (kind === "dial") return { ...base, value: Math.round(signal.value) };
  if (kind === "arm") return { ...base, value: short(signal.value), arm: short(signal.arm) };
  const { song, zone, x, y, to, from } = signal;
  return {
    ...base, zone, x: short(x), y: short(y), to, from,
    title: text(song.title, LONGEST.title), artist: text(song.artist, LONGEST.artist),
    // Cut short, a link would lead somewhere else.
    url: song.url.length > LONGEST.url ? "" : song.url,
    thumbnail: song.thumbnail.length > LONGEST.thumbnail ? "" : song.thumbnail,
  };
}

/** A document as a signal; null when it is none. */
export function fromWire(data: Record<string, unknown> | undefined): Signal | null {
  if (!data) return null;
  const turn = within(data.turn, 0, Number.MAX_SAFE_INTEGER);
  const tab = text(data.tab, LONGEST.tab);
  if (turn === null || !tab) return null;
  const base = { tab, turn, done: data.done === true };
  switch (data.kind) {
    case "dial": {
      const value = within(data.value, 0, 100);
      return value === null ? null : { ...base, kind: "dial", value: Math.round(value) };
    }
    case "arm": {
      const [value, arm] = [within(data.value, 0, 1), within(data.arm, -1, 90)];
      return value === null || arm === null ? null : { ...base, kind: "arm", value, arm };
    }
    case "disc": {
      const [x, y] = [within(data.x, -1, 1), within(data.y, -1, 1)];
      const [to, from] = [place(data.to, 0), place(data.from, -1)];
      const { zone } = data;
      if (x === null || y === null || to === null || from === null) return null;
      if (zone !== "record" && zone !== "crate" && zone !== "list" && zone !== "out") return null;
      return {
        ...base, kind: "disc", zone, x, y, to, from,
        song: {
          title: text(data.title, LONGEST.title) || "A song", artist: text(data.artist, LONGEST.artist),
          url: text(data.url, LONGEST.url), thumbnail: text(data.thumbnail, LONGEST.thumbnail),
        },
      };
    }
    default: return null;
  }
}

// ── the queue as a line of records ─────────────────────────────────────

/** The line of records in the crate, with the place for one more held open. */
export interface Line {
  /** How many records stand in it. */
  count: number;
  /** How wide one is. */
  w: number;
  /** How wide the open place is. */
  gap: number;
  /** Where that is; null while there is none. */
  to: number | null;
}

/** How wide a record stands: all of them in sight if they can be, but none too thin to aim at. */
export function lineOf(count: number, room: number, thin: number, to: number | null): Line {
  const w = Math.round(Math.max(thin, Math.min(38, (room - thin * 2) / Math.max(1, count))));
  return { count, w, gap: w + 26, to };
}
/** Where the record at this place begins. */
export const standsAt = ({ w, gap, to }: Line, i: number) => i * w + (to !== null && i >= to ? gap : 0);
/** From its start to its end, the open place counted in. */
export const lengthOf = (line: Line) => standsAt(line, line.count);

/**
 * The place that `u` (counted from the start of the line) points at. The open
 * place moves out of the way of the hand only once the hand has come half over
 * the next record: so it never flickers between two.
 */
export function aimedAt({ count, w, gap, to }: Line, u: number): number {
  if (to !== null && u >= to * w && u <= to * w + gap) return to;
  const flat = to !== null && u > to * w + gap ? u - gap : u;
  return Math.max(0, Math.min(count, Math.round(flat / w)));
}

/** 1st, 2nd, 3rd, 4th … */
export function nth(n: number): string {
  const tens = n % 100;
  const end = tens > 10 && tens < 14 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th";
  return `${n}${end}`;
}
