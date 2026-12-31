import type { DiscMove } from "../../lib/hands";
import type { Song } from "../jukebox/session";
import { share, unshare } from "./live";
import { EASE, animate, still } from "./tools";

/** A song in the hand, as a record. */
export interface Taken {
  song: Song;
  can: boolean;
  /** Why it cannot be played, when it cannot. */
  why: string;
  play: () => void;
  /** Its key, when it was taken out of the queue. */
  key?: string;
  /** And its place there; -1 for a song from elsewhere. */
  place: number;
  /** It can be put in the queue. */
  keeps: boolean;
  /** Puts it there: at this place, before this song of the queue (none at its end). */
  store: (to: number, before: string | undefined) => void;
}
/** Where a hand is: over the player, over the queue that rolled out of it, or over neither. */
export type Zone = "out" | "record" | "crate";
export interface Held {
  /** Another one for every song taken: the last record may still be landing. */
  id: number;
  what: Taken;
  /** Where its picture was, to go back to. */
  from: DOMRect;
  touch: boolean;
  zone: Zone;
  /** The place in the queue that it is held over. */
  to: number;
  size: number;
  /** No record player is in sight: a place to drop it is shown instead. */
  slot: boolean;
  /** Let go: it is on its way somewhere. */
  done: boolean;
  /** It stands in the queue. */
  filed: boolean;
}
interface Hand {
  held: Held | null;
  /** The records are being changed: the arm stays off. */
  changing: boolean;
  /** The song whose record was just put down by hand, already in sight. */
  landed: string;
}
interface Spot { clientX: number; clientY: number }

/** The queue as a line of records, while it is out of the player. */
export interface CrateHandle {
  el: HTMLElement;
  /** It is out for this page's own hand, not for somebody else's. */
  mine: boolean;
  /** The place in the line under the pointer. */
  aim: (m: Spot) => number;
  /** The song of the queue that this place comes before. */
  before: (to: number) => string | undefined;
  /** The open place in it. */
  open: () => { x: number; y: number; width: number; height: number };
}
/** The queue as a list in the player, in place of the record. */
export interface StackHandle extends CrateHandle {
  /** What of the player plays a song that is put there: the part with the controls. */
  plays: () => Element | null;
}

export const HAND = 118;
/** Without a player in sight, this much of the top of the page takes it. */
const TOP = 118;
/** How long a record is seen in the line before that rolls back in. */
export const FILED_MS = 800;

let taken = 0;
let hand: Hand = { held: null, changing: false, landed: "" };
const watchers = new Set<() => void>();
const put = (next: Partial<Hand>) => {
  hand = { ...hand, ...next };
  watchers.forEach((tell) => tell());
};
export const watchHand = (tell: () => void) => {
  watchers.add(tell);
  return () => void watchers.delete(tell);
};
export const handNow = () => hand;

let crate: CrateHandle | null = null;
export function holdCrate(handle: CrateHandle): () => void {
  crate = handle;
  return () => {
    if (crate === handle) crate = null;
  };
}
let stack: StackHandle | null = null;
export function holdStack(handle: StackHandle): () => void {
  stack = handle;
  return () => {
    if (stack === handle) stack = null;
  };
}
/** The open list, unless it is out of sight: then a place to drop the song is
 *  shown at the top of the page, with a crate of its own. */
const stackNow = () => (hand.held?.slot ? null : stack);
export const crateNow = (): CrateHandle | null => stackNow() ?? crate;
/** The rows of this list are those of the queue in the player. */
export const inStack = (list: Element) => !!stack?.el.contains(list);

// Where it is changes with every move of the pointer: written to the two
// elements directly, not through a render.
let spot = { x: 0, y: 0 };
let pointer: Spot = { clientX: 0, clientY: 0 };
let disc: HTMLElement | null = null;
let word: HTMLElement | null = null;
export const at = (x: number, y: number, k: number) => `translate(${x}px, ${y}px) scale(${k})`;
function place(): void {
  const { held } = hand;
  if (!held || held.done) return;
  if (disc) disc.style.transform = at(spot.x, spot.y, HAND / held.size);
  if (word) {
    const x = Math.max(110, Math.min(window.innerWidth - 110, spot.x));
    word.style.transform = `translate(${x}px, ${spot.y + HAND / 2 + 12}px) translateX(-50%)`;
  }
}
export const holdDisc = (el: HTMLElement | null) => {
  disc = el;
  place();
};
export const holdWord = (el: HTMLElement | null) => {
  word = el;
  place();
};
export const pointerNow = () => pointer;

/** The record on the player, if it can be seen. */
export function platter(): { el: HTMLElement; r: DOMRect } | null {
  const el = document.querySelector<HTMLElement>(".sd .player .disc, .sd :is(.left, .bar) .disc.small");
  const r = el?.getBoundingClientRect();
  return el && r && r.width && r.bottom > 60 && r.top < window.innerHeight - 20 ? { el, r } : null;
}
/** The whole player around it. */
export const panelOf = (p: { el: HTMLElement }) => p.el.closest(".left, .bar")?.getBoundingClientRect() ?? null;

/** Where a list that scrolls with the page ends at the top. */
export function ceiling(): number {
  const bar = document.querySelector(".sd :is(.bar, .held.up)");
  const top = bar ? bar.getBoundingClientRect().bottom : platter() ? 0 : TOP;
  // The search is held there as well, once one has scrolled down to it.
  const find = document.querySelector(".sd .find-all")?.getBoundingClientRect();
  return find && find.top <= top + 1 ? Math.max(top, find.bottom) : top;
}

const inside = (r: DOMRect, m: Spot) =>
  m.clientX >= r.left && m.clientX <= r.right && m.clientY >= r.top && m.clientY <= r.bottom;

/** What the pointer is over. */
export function zoneAt(m: Spot): Zone {
  const line = crateNow();
  if (line?.mine && inside(line.el.getBoundingClientRect(), m)) return "crate";
  const plays = stackNow()?.plays();
  if (plays) return inside(plays.getBoundingClientRect(), m) ? "record" : "out";
  const p = platter();
  const r = p && panelOf(p);
  return (r ? inside(r, m) : m.clientY < TOP) ? "record" : "out";
}

const root = () => document.documentElement.classList;
const CLASSES = ["sd-carrying", "sd-over", "sd-filing"];

/** The record in the hand, for the others: counted from the middle of the
 *  player's own record, since their player may have another size. */
function moveOf({ what, zone, to }: Held): DiscMove {
  const { title, artist, url, thumbnail } = what.song;
  const p = platter();
  const r = p && panelOf(p);
  const part = (at: number, middle: number, low: number, high: number) =>
    Math.max(-1, Math.min(1, at < middle ? (at - middle) / Math.max(1, middle - low) : (at - middle) / Math.max(1, high - middle)));
  const over = zone !== "out" && p && r;
  return {
    kind: "disc", zone, to, from: what.place, song: { title, artist, url, thumbnail },
    x: over ? part(pointer.clientX, p.r.left + p.r.width / 2, r.left, r.right) : 0,
    y: over ? part(pointer.clientY, p.r.top + p.r.height / 2, r.top, r.bottom) : 0,
  };
}

export function carryTo(m: Spot): void {
  const { held } = hand;
  if (!held || held.done) return;
  pointer = { clientX: m.clientX, clientY: m.clientY };
  // Above a finger, which would hide it, but never off the top of the page.
  spot = { x: m.clientX, y: Math.max(held.touch ? HAND / 2 + 4 : 0, m.clientY - (held.touch ? 52 : 0)) };
  place();
  const zone = zoneAt(m);
  const to = zone === "crate" ? crateNow()?.aim(m) ?? held.to : held.to;
  const next = zone === held.zone && to === held.to ? held : { ...held, zone, to };
  // One from the queue is missed there, wherever it is held.
  if (zone === "out" && held.what.place < 0) {
    if (held.zone !== "out") unshare();
  } else if (held.what.can || held.what.keeps) share(moveOf(next));
  if (next === held) return;
  root().toggle("sd-over", zone === "record" && held.what.can);
  root().toggle("sd-filing", zone === "crate");
  put({ held: next });
}
/** The line moved under a hand that did not. */
export const aimAgain = () => carryTo(pointer);

export function take(what: Taken, m: Spot, from: DOMRect, touch: boolean): void {
  const p = platter();
  root().add("sd-carrying");
  put({
    held: {
      id: ++taken, what, from, touch, zone: "out", to: Math.max(0, what.place), size: Math.max(HAND, p?.r.width ?? 0),
      slot: !p, done: false, filed: false,
    },
  });
  carryTo(m);
}

/** Out of the hand; `back` in its list, where it is moved on. */
export function letGo(back = false): void {
  root().remove(...CLASSES);
  if (hand.held && !back) unshare();
  put({ held: null });
}

const settled = (animation: Animation | undefined) => animation?.finished.catch(() => {});
const twoFrames = (then: () => void) => requestAnimationFrame(() => requestAnimationFrame(then));

/**
 * The record that was on goes away and the arm swings out; then this one is
 * put down. `on` is for the player to show the same record, `gone` for the one
 * that was carried.
 */
export async function putOn(el: HTMLElement, size: number, url: string, on: () => void, gone: () => void): Promise<void> {
  const p = platter();
  const r = (p?.el ?? document.querySelector(".sd .drop-slot > i"))?.getBoundingClientRect();
  if (still() || !r) {
    on();
    gone();
    return;
  }
  put({ changing: true });
  const small = !!p?.el.matches(".small");
  const old = animate(p?.el, [
    { transform: "none", opacity: 1 },
    { transform: small ? "scale(.3)" : "translate(-120%, 8%) rotate(-160deg)", opacity: 0 },
  ], { duration: 400, easing: "cubic-bezier(.5, 0, .85, .5)", fill: "forwards" });
  const [x, y, k] = [r.left + r.width / 2, r.top + r.height / 2, r.width / size];
  await settled(animate(el, [
    { transform: getComputedStyle(el).transform },
    { transform: at(x, y, k * 1.1), offset: 0.62, easing: "cubic-bezier(.5, 0, .7, 1)" },
    { transform: at(x, y, k) },
  ], { duration: 640, delay: 60, easing: "cubic-bezier(.3, .7, .3, 1)", fill: "forwards" }));
  put({ changing: false, landed: url });
  on();
  // The player shows the same record by the time the carried one is gone.
  twoFrames(() => {
    old?.cancel();
    gone();
  });
}

/** Turns the record on its edge and stands it in its place in the line. In the
 *  list it lies down where the song's picture will be. */
export async function fileIn(el: HTMLElement, size: number): Promise<void> {
  const flat = !!stackNow();
  const to = crateNow()?.open();
  if (!to) return void (await settled(animate(el, [{ opacity: 1 }, { opacity: 0 }], { duration: 240, fill: "forwards" })));
  const [x, y] = [to.x + to.width / 2, to.y + to.height / 2];
  const how = { duration: 380, easing: "cubic-bezier(.4, .1, .3, 1)", fill: "forwards" } as const;
  if (!flat) animate(el.querySelector(".carried-disc"), [{ transform: "none" }, { transform: "rotateY(84deg)" }], how);
  await settled(animate(el, [
    { transform: getComputedStyle(el).transform, opacity: 1 },
    { opacity: 1, offset: 0.75 },
    { transform: at(x, y, Math.min(HAND, to.height * (flat ? 1 : 0.8)) / size), opacity: 0 },
  ], how));
}

/** Plays a song whose button was pressed: its record flies from there onto the player. */
export function launch(what: Taken, from: Element | null | undefined): void {
  const p = platter();
  const r = from?.getBoundingClientRect();
  const { title, artist, url, thumbnail } = what.song;
  share({ kind: "disc", zone: "record", to: 0, from: what.place, x: 0, y: 0, song: { title, artist, url, thumbnail } }, true);
  if (still() || !p || !r?.height || hand.held) return what.play();
  const size = Math.max(HAND, p.r.width);
  const mine: Held = { id: ++taken, what, from: r, touch: false, zone: "record", to: 0, size, slot: false, done: true, filed: false };
  put({ held: mine });
  const finish = () => hand.held === mine && put({ held: null });
  requestAnimationFrame(() => {
    const el = disc;
    if (!el) {
      finish();
      return what.play();
    }
    el.style.transform = at(r.left + r.width / 2, r.top + r.height / 2, r.height / size);
    void putOn(el, size, url, what.play, finish);
  });
}

/**
 * Lets the record go: over the player it is put on and played, over the queue
 * it is stored there, anywhere else it goes back. `home` shows its row again.
 */
export async function drop(up: boolean, home: () => void): Promise<void> {
  const { held } = hand;
  if (!held) return home();
  root().remove(...CLASSES);
  const { what, from, size, to } = held;
  const play = up && held.zone === "record" && what.can;
  const store = up && held.zone === "crate" && what.keeps;
  const before = store ? crateNow()?.before(to) : undefined;
  let mine: Held = { ...held, done: true, zone: play || store ? held.zone : "out" };
  if (play || store) share(moveOf(mine), true);
  else unshare();
  put({ held: mine });
  const finish = () => hand.held === mine && put({ held: null });
  const el = disc;
  if (still() || !el) {
    finish();
    home();
    if (play) what.play();
    if (store) what.store(to, before);
    return;
  }
  if (play) {
    return putOn(el, size, what.song.url, () => {
      home();
      what.play();
    }, finish);
  }
  if (store) {
    await fileIn(el, size);
    if (hand.held === mine) {
      mine = { ...mine, filed: true };
      put({ held: mine });
    }
    home();
    what.store(to, before);
    setTimeout(finish, FILED_MS);
    return;
  }
  await settled(animate(el, [
    { transform: el.style.transform },
    { transform: at(from.left + from.width / 2, from.top + from.height / 2, from.height / size), opacity: 0.3 },
  ], { duration: 260, easing: EASE, fill: "forwards" }));
  home();
  finish();
}
