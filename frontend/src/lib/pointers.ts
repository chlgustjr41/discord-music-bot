/**
 * Where on the page somebody is, as everyone else sees it: the pointer at what
 * they pressed last. Neither the way of their mouse is told nor where on the
 * thing they pressed: each page has a place of its own for a pointer at it.
 *
 * One document for each person (`presence/{code}/pointers/{id}`). It names the
 * thing without its words: they may be a song that only members may see, and
 * anybody with the code can read this. Free of Firebase, like lib/hands.ts.
 */

export interface Pointer {
  /** The name of the thing: see `placeOf` in side/spots.ts. "" for none. */
  spot: string;
  /** Another number for each press: the same thing may be pressed again. */
  n: number;
  /** They type or turn there: nobody else does so meanwhile. */
  holds: boolean;
  /** They do something on the page, whatever it is. */
  moves: boolean;
  /** Which page it came from: a person may have two of them open. */
  tab: string;
}

/** The same bounds as in firestore.rules. */
export const SPOT = /^[a-z0-9 ./-]{0,64}$/;
const TAB_MOST = 16;
/** The numbers of the presses go round. */
export const PRESSES = 1000;

/** At most this often; only the latest counts. */
export const SEND_MS = 250;
/** Without doing anything for this long, one rests. */
export const REST_MS = 3000;
/** Without a letter for this long, a field is free again. */
export const FREE_MS = 6000;
/** One who types on says so this often … */
export const AGAIN_MS = 5000;
/** … and one who has not said so for this long is gone. */
export const GONE_MS = 14_000;
/** A name comes with the next sign of life (HEARTBEAT_MS in lib/presence.ts) at
 *  the latest: whoever did something is shown without one for this long. */
export const NAME_MS = 30_000;

export const toWire = ({ spot, n, holds, moves, tab }: Pointer): Record<string, string | number | boolean> => ({
  spot: SPOT.test(spot) ? spot : "", n: n % PRESSES, holds, moves, tab: tab.slice(0, TAB_MOST),
});
export function fromWire(data: Record<string, unknown> | undefined): Pointer | null {
  if (typeof data?.spot !== "string" || !SPOT.test(data.spot) || typeof data.tab !== "string") return null;
  return {
    spot: data.spot, n: Number.isInteger(data.n) ? (data.n as number) : 0,
    holds: data.holds === true, moves: data.moves === true, tab: data.tab.slice(0, TAB_MOST),
  };
}
