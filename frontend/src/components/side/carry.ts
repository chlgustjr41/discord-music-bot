import type { Song } from "../jukebox/session";
import { EASE, animate, still } from "./tools";

/** A song in the hand, as a record. */
export interface Taken {
  song: Song;
  can: boolean;
  /** Why it cannot be played, when it cannot. */
  why: string;
  play: () => void;
}
export interface Held {
  /** Another one for every song taken: the last record may still be landing. */
  id: number;
  what: Taken;
  /** Where its picture was, to go back to. */
  from: DOMRect;
  touch: boolean;
  over: boolean;
  size: number;
  /** No record player is in sight: a place to drop it is shown instead. */
  slot: boolean;
  /** Let go: it is on its way somewhere. */
  done: boolean;
}
interface Hand {
  held: Held | null;
  /** The records are being changed: the arm stays off. */
  changing: boolean;
  /** The song whose record was just put down by hand, already in sight. */
  landed: string;
}
interface Spot { clientX: number; clientY: number }

const HAND = 118;
/** Without a player in sight, this much of the top of the page takes it. */
const TOP = 118;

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

// Where it is changes with every move of the pointer: written to the two
// elements directly, not through a render.
let spot = { x: 0, y: 0 };
let disc: HTMLElement | null = null;
let word: HTMLElement | null = null;
const at = (x: number, y: number, k: number) => `translate(${x}px, ${y}px) scale(${k})`;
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

/** The record on the player, if it can be seen. */
function platter(): { el: HTMLElement; r: DOMRect } | null {
  const el = document.querySelector<HTMLElement>(".sd .player .disc, .sd .bar .disc");
  const r = el?.getBoundingClientRect();
  return el && r && r.width && r.bottom > 60 && r.top < window.innerHeight - 20 ? { el, r } : null;
}

/** Where a list that scrolls with the page ends at the top. */
export function ceiling(): number {
  const bar = document.querySelector(".sd .bar");
  return bar ? bar.getBoundingClientRect().bottom : platter() ? 0 : TOP;
}

/** Is this over the record player? */
export function isOver(m: Spot): boolean {
  const r = platter()?.el.closest(".left, .bar")?.getBoundingClientRect();
  if (!r) return m.clientY < TOP;
  return m.clientX >= r.left && m.clientX <= r.right && m.clientY >= r.top && m.clientY <= r.bottom;
}

const root = () => document.documentElement.classList;

export function carryTo(m: Spot): void {
  const { held } = hand;
  if (!held || held.done) return;
  // Above a finger, which would hide it, but never off the top of the page.
  spot = { x: m.clientX, y: Math.max(held.touch ? HAND / 2 + 4 : 0, m.clientY - (held.touch ? 52 : 0)) };
  place();
  const over = isOver(m);
  if (over === held.over) return;
  root().toggle("sd-over", over && held.what.can);
  put({ held: { ...held, over } });
}

export function take(what: Taken, m: Spot, from: DOMRect, touch: boolean): void {
  const p = platter();
  root().add("sd-carrying");
  put({ held: { id: ++taken, what, from, touch, over: false, size: Math.max(HAND, p?.r.width ?? 0), slot: !p, done: false } });
  carryTo(m);
}

export function letGo(): void {
  root().remove("sd-carrying", "sd-over");
  put({ held: null });
}

const settled = (animation: Animation | undefined) => animation?.finished.catch(() => {});

/**
 * Lets the record go: over the player it is put on and played, anywhere else
 * it goes back. `home` shows its row again.
 */
export async function drop(hit: boolean, home: () => void): Promise<void> {
  const { held } = hand;
  if (!held) return home();
  root().remove("sd-carrying", "sd-over");
  const mine: Held = { ...held, done: true };
  put({ held: mine });
  const finish = () => hand.held === mine && put({ held: null });
  const { what, from, size } = mine;
  const play = hit && what.can;
  const el = disc;
  if (still() || !el) {
    finish();
    home();
    if (play) what.play();
    return;
  }
  const now = el.style.transform;
  if (!play) {
    await settled(animate(el, [
      { transform: now },
      { transform: at(from.left + from.width / 2, from.top + from.height / 2, from.height / size), opacity: 0.3 },
    ], { duration: 260, easing: EASE, fill: "forwards" }));
    home();
    finish();
    return;
  }
  // The record that was on goes away and the arm swings out; then the new one is put down.
  const p = platter();
  const target = p?.el ?? document.querySelector(".sd .drop-slot i");
  const r = target?.getBoundingClientRect() ?? from;
  const [x, y, k] = [r.left + r.width / 2, r.top + r.height / 2, r.width / size];
  put({ changing: true });
  const small = !!p?.el.matches(".small");
  const old = animate(p?.el, [
    { transform: "none", opacity: 1 },
    { transform: small ? "scale(.3)" : "translate(-120%, 8%) rotate(-160deg)", opacity: 0 },
  ], { duration: 400, easing: "cubic-bezier(.5, 0, .85, .5)", fill: "forwards" });
  await settled(animate(el, [
    { transform: now },
    { transform: at(x, y, k * 1.1), offset: 0.62, easing: "cubic-bezier(.5, 0, .7, 1)" },
    { transform: at(x, y, k) },
  ], { duration: 640, delay: 60, easing: "cubic-bezier(.3, .7, .3, 1)", fill: "forwards" }));
  put({ changing: false, landed: what.song.url });
  home();
  what.play();
  // The player shows the same record by the time the one in the hand is gone.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    old?.cancel();
    finish();
  }));
}
