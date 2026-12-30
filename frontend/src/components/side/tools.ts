import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { ANONYMOUS_NAME } from "../../lib/identity";
import { safeArtworkUrl } from "../../lib/artwork";
import { still } from "../jukebox/feel";

export { still };

export const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(" ");

const asks = (query: string) => typeof window.matchMedia === "function" && window.matchMedia(query).matches;
/** The one-column layout: the same width as in side.css. */
export const isPhone = () => asks("(max-width: 760px)");
/** The main pointer is a finger. */
export const isTouch = () => asks("(pointer: coarse)");

export const EASE = "cubic-bezier(.2, .8, .2, 1)";

/** Which movement side.css makes of a change. */
export type Move = "forward" | "back" | "fold" | "stack" | "unstack" | "maker" | "about" | "beside" | "fade";
let moving: ViewTransition | null = null;

/**
 * Changes the page while the browser moves its old picture into the new one.
 * At once for readers who asked for less motion, or whose browser cannot.
 */
export function morph(kind: Move, change: () => void): void {
  const root = document.documentElement;
  if (still() || typeof document.startViewTransition !== "function") return change();
  root.dataset.move = kind;
  const mine = (moving = document.startViewTransition(() => flushSync(change)));
  // Rejects when the browser skips it, as in a hidden tab; the change is made all the same.
  mine.ready.catch(() => {});
  mine.finished.catch(() => {}).finally(() => {
    if (moving !== mine) return;
    moving = null;
    delete root.dataset.move;
  });
}

/** An animation on an element, where the browser has them; undefined otherwise. */
export const animate = (el: Element | null | undefined, frames: Keyframe[], how: number | KeyframeAnimationOptions) =>
  el && !still() && typeof el.animate === "function" ? el.animate(frames, how) : undefined;

/** A row leaves to the side before it is really taken out. */
export async function leave(el: Element | null | undefined, then: () => void): Promise<void> {
  const going = animate(
    el,
    [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateX(36px)" }],
    { duration: 170, easing: "ease-in", fill: "forwards" },
  );
  await going?.finished.catch(() => {});
  then();
  // It is still there when that could not be saved: show it again.
  if (going) setTimeout(() => going.cancel(), 1500);
}

/** Calls `close` on a press outside of the element, or on Escape. */
export function useDismiss(el: RefObject<Element | null>, open: boolean, close: () => void): void {
  const closing = useRef(close);
  useEffect(() => {
    closing.current = close;
  });
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!el.current?.contains(e.target as Node)) closing.current();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") closing.current();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", escape, true);
    };
  }, [el, open]);
}

// ── what is remembered ─────────────────────────────────────────────────

/** Kept in this browser between visits. */
export function recall<T>(name: string, start: T): T {
  try {
    const kept = JSON.parse(localStorage.getItem(`jacky:side:${name}`) ?? "null") as T | null;
    return typeof kept === typeof start ? (kept as T) : start;
  } catch {
    return start; // storage blocked, or not ours
  }
}
export function remember(name: string, value: unknown): void {
  try {
    localStorage.setItem(`jacky:side:${name}`, JSON.stringify(value));
  } catch {
    // It lasts until the page closes.
  }
}

const kept = new Map<string, unknown>();
/** State that outlives its page of the dashboard, so that a tab is as one left it. */
export function useKept<T>(name: string, start: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => (kept.has(name) ? (kept.get(name) as T) : start));
  const set = useCallback((next: T) => {
    kept.set(name, next);
    setValue(next);
  }, [name]);
  return [value, set];
}
/** Keeps something for a page of the dashboard that is not open now. */
export const keep = (name: string, value: unknown) => void kept.set(name, value);
let keptOf = "";
const starters: (() => void)[] = [];
/** To be told when that happens, for whatever else is kept. */
export const onKeepFor = (start: () => void) => void starters.push(start);
/** Another session starts from nothing. */
export function keepFor(session: string): void {
  if (keptOf !== session) {
    kept.clear();
    starters.forEach((start) => start());
  }
  keptOf = session;
}

/** Where the line under the chosen one of a row of tabs stands. */
export function useLine<Row extends HTMLElement>(dep: unknown) {
  const row = useRef<Row>(null);
  const [at, setAt] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const el = row.current;
    if (!el) return;
    const measure = () => {
      const on = el.querySelector<HTMLElement>("[aria-current], [aria-pressed=true]");
      setAt((was) =>
        !on ? null : was?.left === on.offsetLeft && was.width === on.offsetWidth ? was : { left: on.offsetLeft, width: on.offsetWidth });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [dep]);
  return [row, at] as const;
}

// ── names and pictures ─────────────────────────────────────────────────

/** A person's name as this reader sees it. Everyone without a name goes by
 *  the same one, so that name never says "Me". */
export const whose = (name: string | undefined, me: string) =>
  !name || name === "Unknown" ? "someone" : name === ANONYMOUS_NAME ? "a guest" : name === me ? "Me" : name;
export const isMe = (name: string | undefined, me: string) => !!name && name !== ANONYMOUS_NAME && name === me;

const YOUTUBE = /(?:[?&]v=|youtu\.be\/|\/shorts\/|\/vi\/)([\w-]{11})(?![\w-])/;

/**
 * The picture of a song. YouTube has one of every video at a fixed address,
 * so a song without a stored picture still gets its own; the small one has
 * no black bars and is a tenth of the size of the one the bot stores.
 */
export function pictureOf(song: { url?: string; thumbnail?: string }, big = false): string | null {
  const id = YOUTUBE.exec(song.url ?? "")?.[1] ?? YOUTUBE.exec(song.thumbnail ?? "")?.[1];
  if (id) return safeArtworkUrl(`https://i.ytimg.com/vi/${id}/${big ? "hqdefault" : "mqdefault"}.jpg`);
  return safeArtworkUrl(song.thumbnail);
}

/** The middle of what is on the page, in its pixels. */
export const middleOf = (el: Element | null) => {
  const b = el?.getBoundingClientRect();
  return b ? [b.left + b.width / 2, b.top + b.height / 2] as const : [0, 0] as const;
};
