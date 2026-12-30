import type { Deck, Words } from "../../lib/together";
import { onKeepFor, recall } from "./tools";

/**
 * A piece of the page that everybody has in common: what one of them does with
 * it is seen by all. hooks/useTogether.ts plugs it in; unplugged, it is this
 * page's own.
 */
export interface Common<T> {
  value: T;
  /** Whose doing it is: an id as in the presence row; "" for this page's own. */
  by: string;
  /** They are at it at this moment. */
  live: boolean;
}

/** Nobody's words change under their own fingers: others are heard this long after the last letter. */
export const QUIET_MS = 1200;
/** Somebody is "at it" for this long after what they did last. */
export const CALM_MS = 2500;

type Send<T> = (value: T) => Promise<void>;

export function commonOf<T>(start: () => T, every: number) {
  let now: Common<T> = { value: start(), by: "", live: false };
  const watchers = new Set<() => void>();
  let send: Send<T> | null = null;
  /** Not sent yet: only the latest counts. */
  let next: { value: T } | null = null;
  let busy = false;
  let last = 0;
  let mineUntil = 0;
  /** What somebody else did meanwhile. */
  let later: { value: T; by: string } | null = null;
  let soon: ReturnType<typeof setTimeout> | undefined;
  let rest: ReturnType<typeof setTimeout> | undefined;
  let calm: ReturnType<typeof setTimeout> | undefined;

  const put = (to: Common<T>) => {
    now = to;
    watchers.forEach((tell) => tell());
  };
  const show = (value: T, by: string, live: boolean) => {
    clearTimeout(calm);
    put({ value, by, live });
    if (live) calm = setTimeout(() => put({ ...now, live: false }), CALM_MS);
  };
  const pump = (): void => {
    clearTimeout(soon);
    if (busy || !next || !send) return;
    const since = Date.now() - last;
    if (since >= 0 && since < every) {
      soon = setTimeout(pump, every - since);
      return;
    }
    const mine = send;
    const { value } = next;
    next = null;
    busy = true;
    last = Date.now();
    mine(value)
      .catch((e) => {
        // Not allowed, and it will not be the next time either. The page works without.
        console.warn("together: the others cannot be told", e);
        if (send === mine) send = null;
      })
      .finally(() => {
        if (send && send !== mine) return;
        busy = false;
        pump();
      });
  };
  /** After the last letter of one's own: what the others did since then. */
  const settle = (): void => {
    if (send && (busy || next)) {
      rest = setTimeout(settle, 200);
      return;
    }
    const heard = later;
    later = null;
    if (heard) show(heard.value, heard.by, true);
  };

  const common = {
    now: () => now,
    watch: (tell: () => void) => {
      watchers.add(tell);
      return () => void watchers.delete(tell);
    },
    /** This page does something with it. */
    say(value: T): void {
      clearTimeout(calm);
      put({ value, by: "", live: false });
      if (!send) return;
      mineUntil = Date.now() + QUIET_MS;
      clearTimeout(rest);
      rest = setTimeout(settle, QUIET_MS);
      next = { value };
      pump();
    },
    /** Another page did. `live` unless it was a while ago. */
    hear(value: T, by: string, live = true): void {
      if (Date.now() < mineUntil || busy || next) later = { value, by };
      else show(value, by, live);
    },
    /** What this page said has arrived: whatever came before it is gone. */
    echo(): void {
      later = null;
    },
    plug(to: Send<T> | null): void {
      send = to;
      [soon, rest].forEach(clearTimeout);
      [next, later, busy, mineUntil] = [null, null, false, 0];
      if (to || (!now.by && !now.live)) return;
      clearTimeout(calm);
      put({ ...now, by: "", live: false });
    },
    /** Another session starts from nothing. */
    reset(): void {
      clearTimeout(calm);
      later = null;
      put({ value: start(), by: "", live: false });
    },
  };
  onKeepFor(common.reset);
  return common;
}

/** The search above the tabs. */
export const search = commonOf<Words>(() => ({ text: "", way: "online", caret: 0 }), 250);
/** What the player shows. */
export const deck = commonOf<Deck>(() => ({ stacked: false, disc: recall<Deck["disc"]>("disc", "label") }), 250);
