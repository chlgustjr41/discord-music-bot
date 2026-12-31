import { hash } from "../../lib/jukebox";
import type { Place } from "../../lib/pointers";

/**
 * The names of the things on the page, by which another page finds the same
 * thing: however large it is there, and wherever it stands.
 *
 * What matters most has a name of its own (`data-spot`). Everything else goes
 * by a number made from its words, and a button of a song by its song and its
 * place there. The words themselves never leave the page.
 */

/** The parts of the page. A thing is looked for in its own part first: a song
 *  may be in the queue of the player and in the list beside it. */
const PARTS: [string, string][] = [
  ["top", ".banner"], ["player", ".held.up, .left, .bar"], ["find", ".find-all"], ["tabs", ".tabs"], ["pane", ".pane"], ["page", ".right"],
];
const THINGS = "[data-spot], button, a, input, textarea, [role=slider], [data-key], canvas";
/** Only the reader has these open. */
const OWN = "dialog, [popover], .pop, .song-full, .toast-place";

const number = (text: string) => hash(text).toString(36);
/** What it says, without the numbers in it: they change under one's hand. */
const wordsOf = (el: Element) => (el.getAttribute("aria-label") ?? el.textContent ?? "").replace(/[\d\s]+/g, " ").trim().slice(0, 200);

/** Its name within its part. */
function nameOf(el: Element): string {
  if (el instanceof HTMLElement && el.dataset.spot) return el.dataset.spot;
  const row = el.closest<HTMLElement>("[data-key]");
  if (row) {
    const name = `s.${number(row.dataset.key ?? "")}`;
    const nth = el === row ? -1 : [...row.querySelectorAll("button, a")].indexOf(el);
    return nth < 0 ? name : `${name}.${nth}`;
  }
  return `w.${number(`${el.tagName} ${wordsOf(el)}`)}`;
}

/** What was pressed there; null for what the others do not have. */
export function placeOf(target: Element, at?: { clientX: number; clientY: number }): Place | null {
  const el = target.closest(THINGS);
  if (!el?.closest(".sd") || el.closest(OWN)) return null;
  const part = PARTS.find(([, where]) => el.closest(where));
  if (!part) return null;
  const r = el.getBoundingClientRect();
  // Pressed with a key, or without a layout: its middle.
  const on = at && (at.clientX || at.clientY) && r.width && r.height;
  const within = (v: number) => Math.max(0.08, Math.min(0.92, v));
  // In a field it stands under the words, not on them.
  const types = el.matches("input:not([type=range])");
  return {
    spot: `${part[0]}/${nameOf(el)}`,
    x: on ? within((at.clientX - r.left) / r.width) : 0.5, y: types ? 1 : on ? within((at.clientY - r.top) / r.height) : 0.5,
  };
}

const seen = (el: Element) => el.getClientRects().length > 0;
/** The same thing on this page: or its song, or its part, when it is not here. */
export function findSpot(spot: string): { el: Element; exact: boolean } | null {
  const [part, name = ""] = spot.split("/");
  const page = document.querySelector(".sd");
  const own = PARTS.find(([id]) => id === part);
  if (!page || !own || !name) return null;
  const places = [...page.querySelectorAll(own[1])].filter(seen);
  const look = (among: Element[], wanted: string) => {
    for (const place of among) {
      for (const el of place.querySelectorAll(THINGS)) if (!el.closest(OWN) && nameOf(el) === wanted && seen(el)) return el;
    }
    return undefined;
  };
  const song = /^s\.[a-z0-9]+(?=\.)/.exec(name)?.[0];
  const el = look(places, name) ?? (song && look(places, song)) ?? look([page], name) ?? (song && look([page], song));
  if (el) return { el, exact: true };
  return places[0] ? { el: places[0], exact: false } : null;
}
