import { useSyncExternalStore } from "react";
import {
  AGAIN_MS, FREE_MS, GONE_MS, NAME_MS, PRESSES, REST_MS, SEND_MS, type Pointer,
} from "../../lib/pointers";
import { tab } from "./live";

/**
 * Where everybody is on the page. This page's own place goes out through
 * whatever hooks/usePointers.ts has plugged in; those of the others are kept
 * here, for side/PointerView.tsx to show and for the fields to know who is in them.
 */
type Send = (pointer: Pointer) => Promise<void>;

// ── what this page tells ───────────────────────────────────────────────

let send: Send | null = null;
let selfId = "";
let mine: Pointer = { spot: "", n: 0, holds: false, moves: false, tab };
let told = "";
/** The others show this page's pointer somewhere. */
let shown = false;
/** What was pressed, where it is known, and the song it belongs to. */
let pressed: Element | null = null;
let group: Element | null = null;
let last = 0;
let busy = false;
let soon: ReturnType<typeof setTimeout> | undefined;
let rest: ReturnType<typeof setTimeout> | undefined;
let free: ReturnType<typeof setTimeout> | undefined;

function pump(): void {
  clearTimeout(soon);
  // Until something was pressed there is no place to show.
  if (!send || busy || (!mine.spot && !shown)) return;
  const said = JSON.stringify(mine);
  const since = Date.now() - last;
  if (said === told && !(mine.holds && since >= AGAIN_MS)) return;
  if (since >= 0 && since < SEND_MS) {
    soon = setTimeout(pump, SEND_MS - since);
    return;
  }
  [busy, last, told, shown] = [true, Date.now(), said, !!mine.spot];
  const to = send;
  to(mine)
    .catch((e) => {
      // Not allowed, and it will not be the next time either. The page works without.
      console.warn("pointers: the others cannot be told", e);
      if (send === to) send = null;
    })
    .finally(() => {
      busy = false;
      pump();
    });
}
const say = (change: Partial<Pointer>) => {
  mine = { ...mine, ...change };
  pump();
};

/** What a thing stands and goes with: the song, or the search, it belongs to. */
export const groupOf = (el: Element | null) => el?.closest("li, .searched") ?? null;
/** The reader pressed something. */
export function point(spot: string, el: Element | null = null): void {
  [pressed, group] = [el, groupOf(el)];
  // Elsewhere, what they held is free.
  if (spot !== mine.spot) letGo();
  say({ spot, n: (mine.n + 1) % PRESSES });
}
/** Another number after each press. */
export const presses = () => mine.n;
/** What they pressed is gone from the page, with the screen it was on: then
 *  they are nowhere, until they press something again. `there` looks for it. */
export function leaveGone(there: (spot: string, el: Element | null, group: Element | null) => boolean): void {
  if (mine.spot && !mine.holds && !there(mine.spot, pressed, group)) say({ spot: "" });
}
/** They do something: move the mouse, type, scroll. */
export function stir(): void {
  clearTimeout(rest);
  rest = setTimeout(() => say({ moves: false }), REST_MS);
  if (!mine.moves) say({ moves: true });
}
/** They type here: the others wait until they stop. */
export function hold(spot: string): void {
  if (mine.spot !== spot) [pressed, group] = [null, null];
  clearTimeout(free);
  free = setTimeout(letGo, FREE_MS);
  say(mine.spot === spot ? { holds: true } : { spot, n: (mine.n + 1) % PRESSES, holds: true });
}
export function letGo(): void {
  clearTimeout(free);
  if (mine.holds) say({ holds: false });
}
/** They are typing somewhere: nothing may change under their hands. */
export const holding = () => mine.holds;

/** Where to say it, and whose page this is; null when there is nobody to say it to. */
export function pointThrough(to: Send | null, id = ""): void {
  [send, selfId, told, shown] = [to, id, "", false];
  if (to) return pump();
  [soon, rest, free].forEach(clearTimeout);
  mine = { ...mine, spot: "", holds: false, moves: false };
}

// ── what it hears of the others ────────────────────────────────────────

/** `fresh`: they did something a moment ago, so they are here, whether or not
 *  their name has come. */
export type Other = Pointer & { fresh?: boolean };
export type Others = ReadonlyMap<string, Other>;
let others: Others = new Map();
const watchers = new Set<() => void>();
const lost = new Map<string, ReturnType<typeof setTimeout>>();
const aging = new Map<string, ReturnType<typeof setTimeout>>();
/** Changes what is known of one of them, if they are there still. */
const mark = (id: string, change: Partial<Other>) => {
  const was = others.get(id);
  if (was) put(new Map(others).set(id, { ...was, ...change }));
};
const put = (to: Others) => {
  others = to;
  watchers.forEach((tell) => tell());
};
export const watchPointers = (tell: () => void) => {
  watchers.add(tell);
  return () => void watchers.delete(tell);
};
export const pointersNow = () => others;

/** What a page says; null when it is gone. `old`: from before this page was there. */
export function hearPointer(id: string, pointer: Pointer | null, old = false): void {
  clearTimeout(lost.get(id));
  clearTimeout(aging.get(id));
  // The reader's own other page is no company.
  if (id === selfId || pointer?.tab === tab) return;
  const next = new Map(others);
  if (pointer?.spot) next.set(id, old ? { ...pointer, holds: false, moves: false } : { ...pointer, fresh: true });
  else if (!next.delete(id)) return;
  if (pointer && !old && (pointer.holds || pointer.moves)) {
    // A page that was closed does not say that it let go.
    lost.set(id, setTimeout(() => mark(id, { holds: false, moves: false }), pointer.holds ? GONE_MS : 60_000));
  }
  if (pointer && !old) aging.set(id, setTimeout(() => mark(id, { fresh: false }), NAME_MS));
  put(next);
}
export function forgetPointers(): void {
  for (const timers of [lost, aging]) {
    timers.forEach(clearTimeout);
    timers.clear();
  }
  if (others.size) put(new Map());
}

/** The name of the field without the part of the page it is in. */
const fieldOf = (spot: string) => spot.slice(spot.lastIndexOf("/") + 1);
/** Who else is in this field; "" for nobody. Of two who began at the same
 *  moment both would give way: so the first of their ids has it. */
export function holderOf(spot: string): string {
  if (!spot) return "";
  for (const [id, p] of others) {
    if (p.holds && fieldOf(p.spot) === spot && !(mine.holds && fieldOf(mine.spot) === spot && selfId < id)) return id;
  }
  return "";
}
export const useHolder = (spot: string) => useSyncExternalStore(watchPointers, () => holderOf(spot));

// ── a hand that has to wait ────────────────────────────────────────────

/** Somebody tried what another one is using: what to tell them, and where. */
export interface Refusal {
  el: Element;
  by: string;
  key: number;
}
let refusal: Refusal | null = null;
let tries = 0;
const hearers = new Set<() => void>();
const tell = (to: Refusal | null) => {
  refusal = to;
  hearers.forEach((f) => f());
};
export const watchRefusal = (f: () => void) => {
  hearers.add(f);
  return () => void hearers.delete(f);
};
export const refusalNow = () => refusal;
export const refuse = (el: Element, by: string) => tell({ el, by, key: ++tries });
export const forgetRefusal = () => {
  if (refusal) tell(null);
};
