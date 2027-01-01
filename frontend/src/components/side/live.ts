import {
  AFTER_MS, LOST_MS, SEND_MS, STILL_MS, type ArmMove, type DiscMove, type Move, type Signal,
} from "../../lib/hands";

/**
 * The hands on the record player, between the pages that have it open. This
 * page's own goes out through whatever hooks/useHands.ts has plugged in; what
 * it hears of the others is kept here, for the player to follow.
 */

type Send = (signal: Signal | null) => Promise<void>;

/** Tells this page from another one of the same person. */
export const tab = Math.random().toString(36).slice(2, 10) || "page";

// ── what this page tells ───────────────────────────────────────────────

let send: Send | null = null;
let turn = 0;
let said: Signal | null = null;
/** Not sent yet: only the latest counts. Undefined when there is nothing. */
let next: Signal | null | undefined;
let busy = false;
let last = 0;
let soon: ReturnType<typeof setTimeout> | undefined;
let rest: ReturnType<typeof setTimeout> | undefined;
let after: ReturnType<typeof setTimeout> | undefined;

function pump(): void {
  if (busy || next === undefined || !send) return;
  clearTimeout(soon);
  const what = next;
  // Less than nothing when the computer's clock was put back meanwhile.
  const since = Date.now() - last;
  // The end of a movement does not wait.
  if (since >= 0 && since < SEND_MS && what && !what.done) {
    soon = setTimeout(pump, SEND_MS - since);
    return;
  }
  next = undefined;
  busy = true;
  last = Date.now();
  clearTimeout(rest);
  const mine = send;
  mine(what)
    .catch((e) => {
      // Not allowed, and it will not be the next time either. The page works without.
      console.warn("live: the others cannot be told", e);
      if (send === mine) send = null;
    })
    .finally(() => {
      busy = false;
      if (said && !said.done) rest = setTimeout(() => push(said), STILL_MS);
      pump();
    });
}
function push(signal: Signal | null): void {
  next = signal;
  pump();
}

/** Tells the others of a movement; `done` when the hand has let go there. */
export function share(move: Move, done = false): void {
  // It is where it was: the hand rests.
  if (!done && said && !said.done && JSON.stringify({ ...said, ...move }) === JSON.stringify(said)) return;
  clearTimeout(after);
  if (!said || said.done || said.kind !== move.kind) turn++;
  said = { ...move, tab, turn, done };
  push(said);
  if (!done) return;
  after = setTimeout(unshare, AFTER_MS);
  changed();
}
/** The movement came to nothing, or all is said. */
export function unshare(): void {
  clearTimeout(after);
  clearTimeout(rest);
  if (!said) return;
  said = null;
  push(null);
  changed();
}
/** Where to say it; null when there is nobody to say it to. */
export function tellThrough(to: Send | null): void {
  // Leaving in the middle of a movement: take it along.
  if (!to && send && said) void send(null).catch(() => {});
  send = to;
  if (to) return;
  [soon, rest, after].forEach(clearTimeout);
  [said, next, busy] = [null, undefined, false];
}

// ── what it hears of the others ────────────────────────────────────────

export interface Guest {
  id: string;
  signal: Signal;
  /** The hand took it back: it fades. */
  gone: boolean;
  /** It stands in the queue here already. */
  filed: boolean;
}
export type DiscGuest = Guest & { signal: Extract<Signal, DiscMove> };

let guests: readonly Guest[] = [];
const watchers = new Set<() => void>();
const lost = new Map<string, ReturnType<typeof setTimeout>>();
/** The movements that were shown to their end. */
const ended = new Map<string, string>();
const markOf = ({ tab: from, turn: n }: Signal) => `${from}/${n}`;
export const moveOf = (guest: Guest) => `${guest.id}/${markOf(guest.signal)}`;

const changed = () => watchers.forEach((tell) => tell());
function put(list: readonly Guest[]): void {
  guests = list;
  changed();
}
const without = (id: string) => guests.filter((g) => g.id !== id);
const update = (guest: Guest, change: Partial<Guest>) => put(guests.map((g) => (g === guest ? { ...g, ...change } : g)));
const same = (guest: Guest) => guests.find((g) => moveOf(g) === moveOf(guest));

export const watchGuests = (tell: () => void) => {
  watchers.add(tell);
  return () => void watchers.delete(tell);
};
export const guestsNow = () => guests;
const holds = (g: Guest): g is DiscGuest => g.signal.kind === "disc";
/** It is over the player, as a record; not in its list, or on the way between them. */
const flies = ({ signal }: DiscGuest): boolean => signal.zone === "record" || signal.zone === "crate";
export const isDisc = (g: Guest): g is DiscGuest => holds(g) && flies(g);
/** The record in somebody else's hand, if there is one. */
export const discNow = (): DiscGuest | null => guests.find(isDisc) ?? null;
let row: DiscGuest | null = null;
/** The song of the queue in somebody else's hand, wherever they hold it. While
 *  this page's own hand is in the list, nothing moves there under it. */
export const rowNow = (): DiscGuest | null => {
  if (said?.kind === "disc" && !said.done) return row;
  row = guests.find((g): g is DiscGuest => holds(g) && g.signal.from >= 0 && !g.gone) ?? null;
  return row;
};
/** Who else is doing this; "" for nobody. One who has let go is not in the way. */
const byOf = (kind: Move["kind"]) => () => guests.find((g) => g.signal.kind === kind && !g.signal.done)?.id ?? "";
export const dialBy = byOf("dial");
export const armBy = byOf("arm");
/** Where somebody else is turning the volume to. */
export const dialNow = (): number | null => {
  const of = guests.find((g) => g.signal.kind === "dial")?.signal;
  return of?.kind === "dial" ? of.value : null;
};
/** Where somebody else is moving the song to. */
export const armNow = (): (ArmMove & Signal) | null => {
  const of = guests.find((g) => g.signal.kind === "arm")?.signal;
  return of?.kind === "arm" ? of : null;
};

const FADE_MS = 300;

/** What a page says; null when it says nothing any more. */
export function hear(id: string, signal: Signal | null): void {
  clearTimeout(lost.get(id));
  // It is this very page, or it was shown to its end here.
  if (signal?.tab === tab) signal = null;
  const was = guests.find((g) => g.id === id);
  if (signal && ended.get(id) === markOf(signal)) return;
  if (signal) {
    lost.set(id, setTimeout(() => hear(id, null), LOST_MS));
    const mine = was && markOf(was.signal) === markOf(signal) ? was : undefined;
    // Let go is let go, whatever arrives late.
    if (mine?.signal.done) return;
    const guest: Guest = { id, signal, gone: false, filed: false };
    put([...without(id), guest]);
    // Moved within its list, it lies where it was put until the queue has it there.
    if (holds(guest) && !flies(guest) && signal.done) {
      clearTimeout(lost.get(id));
      lost.set(id, setTimeout(() => finishGuest(guest), AFTER_MS));
    }
    return;
  }
  if (!was || was.gone) return;
  if (!holds(was)) return put(without(id));
  if (!flies(was)) return was.signal.done ? finishGuest(was) : put(without(id));
  // A record that was let go is on its way somewhere: that ends by itself.
  if (was.signal.done) {
    lost.set(id, setTimeout(() => finishGuest(was), LOST_MS));
    return;
  }
  update(was, { gone: true });
  setTimeout(() => finishGuest(was), FADE_MS);
}
/** It stands in the line now. */
export function fileGuest(guest: Guest): void {
  const now = same(guest);
  if (now) update(now, { filed: true });
}
/** This movement was shown to its end. */
export function finishGuest(guest: Guest): void {
  ended.set(guest.id, markOf(guest.signal));
  if (same(guest)) put(without(guest.id));
}
/** Another session, or none. */
export function forgetGuests(): void {
  lost.forEach(clearTimeout);
  lost.clear();
  ended.clear();
  if (guests.length) put([]);
}
