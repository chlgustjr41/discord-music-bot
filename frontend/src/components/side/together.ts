import { useCallback, useSyncExternalStore } from "react";
import { BOXES, type Box, type Deck, type Words } from "../../lib/together";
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

/** `private`: on their own again, readers have what they had themselves, and
 *  not what somebody else typed last. */
export function commonOf<T>(start: () => T, every: number, { private: own = false } = {}) {
  let now: Common<T> = { value: start(), by: "", live: false };
  /** What this page did last. */
  let mineLast = now.value;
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
        // One after the other, also over a new connection: an older one that
        // arrives last would stay.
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
      mineLast = value;
      clearTimeout(calm);
      put({ value, by: "", live: false });
      if (!send) return;
      mineUntil = Date.now() + QUIET_MS;
      clearTimeout(rest);
      rest = setTimeout(settle, QUIET_MS);
      next = { value };
      pump();
    },
    /** Tells it again as it is, to whoever comes now. */
    renew(): void {
      if (!send || busy || next) return;
      next = { value: now.value };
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
      [next, later, mineUntil] = [null, null, 0];
      if (to || (!now.by && !now.live)) return;
      clearTimeout(calm);
      put({ value: own ? mineLast : now.value, by: "", live: false });
    },
    /** Another session starts from nothing. */
    reset(): void {
      clearTimeout(calm);
      later = null;
      mineLast = start();
      put({ value: mineLast, by: "", live: false });
    },
  };
  onKeepFor(common.reset);
  return common;
}

/** The search above the tabs. */
export const search = commonOf<Words>(() => ({ text: "", way: "online", caret: 0 }), 250, { private: true });
/** What the player shows. */
export const deck = commonOf<Deck>(() => ({ folded: recall("folded", false), stacked: false, disc: recall<Deck["disc"]>("disc", "label") }), 250);

/** What each of the others is when nobody has touched it. */
const STARTS: Record<Box, string> = {
  page: "queue", shelf: "might", group: "every", happened: "all", taste: "sound", map: "", ours: "", word: "", bot: "", filter: "all",
};
/** What one types: a text of one's own when one is alone again. */
const TYPED: readonly Box[] = ["map", "word", "bot"];
export const boxes = Object.fromEntries(
  BOXES.map((name) => [name, commonOf<string>(() => STARTS[name], 250, { private: TYPED.includes(name) })]),
) as Record<Box, ReturnType<typeof commonOf<string>>>;

/** A choice or a text on the page that is the same for everybody. `known` are
 *  the values there are: anybody can write anything there. */
export function useShared<T extends string>(name: Box, known?: readonly T[]): [T, (value: T) => void] {
  const { watch, now, say } = boxes[name];
  const { value } = useSyncExternalStore(watch, now);
  const set = useCallback((to: T) => {
    if (now().value !== to) say(to);
  }, [now, say]);
  return [(!known || known.includes(value as T) ? value : STARTS[name]) as T, set];
}
