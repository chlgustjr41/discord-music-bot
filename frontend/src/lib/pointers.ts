/**
 * Where on the page somebody is, as everyone else sees it: the pointer beside
 * what they pressed last. Not the way of their mouse, only its stops: the
 * pages have different sizes, and a press is one small message.
 *
 * One document for each person (`presence/{code}/pointers/{id}`). It names the
 * thing without its words: they may be a song that only members may see, and
 * anybody with the code can read this. Free of Firebase, like lib/hands.ts.
 */

export interface Place {
  /** The name of the thing: see `placeOf` in side/spots.ts. "" for none yet. */
  spot: string;
  /** Where on it, as shares of its size. */
  x: number;
  y: number;
}
export interface Pointer extends Place {
  /** They type or turn there: nobody else does so meanwhile. */
  holds: boolean;
  /** Their mouse moves on the page. */
  moves: boolean;
  /** Which page it came from: a person may have two of them open. */
  tab: string;
}

/** The same bounds as in firestore.rules. */
export const SPOT = /^[a-z0-9 ./-]{0,64}$/;
const TAB_MOST = 16;

/** At most this often; only the latest counts. */
export const SEND_MS = 250;
/** Without a move for this long, a mouse rests. */
export const REST_MS = 4000;
/** Without a letter for this long, a field is free again. */
export const FREE_MS = 6000;
/** One who types on says so this often … */
export const AGAIN_MS = 5000;
/** … and one who has not said so for this long is gone. */
export const GONE_MS = 14_000;

const share = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0.5);
const short = (value: number) => Math.round(share(value) * 100) / 100;

export const toWire = ({ spot, x, y, holds, moves, tab }: Pointer): Record<string, string | number | boolean> => ({
  spot: SPOT.test(spot) ? spot : "", x: short(x), y: short(y), holds, moves, tab: tab.slice(0, TAB_MOST),
});
export function fromWire(data: Record<string, unknown> | undefined): Pointer | null {
  if (typeof data?.spot !== "string" || !SPOT.test(data.spot) || typeof data.tab !== "string") return null;
  return {
    spot: data.spot, x: share(data.x), y: share(data.y), holds: data.holds === true, moves: data.moves === true, tab: data.tab.slice(0, TAB_MOST),
  };
}
