import { hash } from "../../lib/jukebox";
import { groupOf } from "./pointers";
import { boxes, search } from "./together";

/**
 * The names of the things on the page, by which another page finds the same
 * thing: however large it is there, and wherever it stands.
 *
 * What matters most has a name of its own (`data-spot`). Where everything is
 * open to all, the rest goes by a number made from its words, and a button of a
 * song by its song and its place there.
 *
 * Such a number can be guessed: whoever has a list of songs can try them all.
 * So on a page that may show what only members see (any pane that is not marked
 * `data-public`), a thing goes by its place in the pane alone, which says
 * nothing of the song.
 *
 * What is on a page is found on that page only, and a song of a list only in
 * that list: with another one open, nobody is at it any more.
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

/** Which page is open in the pane; with `list`, which list on it as well. */
function screenOf(pane: Element, list: boolean): string {
  const page = (pane as HTMLElement).dataset.page ?? "";
  if (!list) return number(page);
  const { text, way } = search.now().value;
  const chosen = (["shelf", "group", "taste", "happened", "filter"] as const).map((box) => boxes[box].now().value);
  return number([page, page === "add" ? `${way} ${text}` : "", ...chosen].join("\n"));
}

/** It may say something that only members see. */
const guarded = (el: Element) => !!el.closest(".right") && !el.closest(".tabs, .find-all, [data-public]");
/** The rows in there, or the things that are in no row. */
const rowsIn = (place: Element) => [...place.querySelectorAll("li")];
const looseIn = (place: Element) => [...place.querySelectorAll(THINGS)].filter((el) => !el.closest("li"));
const buttonsOf = (row: Element) => [...row.querySelectorAll("button, a, input")];
/** Its place among the rows of the pane (`l`), or among the rest (`n`), and how
 *  many there are: with another number of them it is another list, and the same
 *  place another song. A button goes by its row as well: it may turn into a
 *  sign when it is pressed. */
function countOf(el: Element): string {
  const place = el.closest(".pane, .right")!;
  const row = el.closest("li");
  const all = row ? rowsIn(place) : looseIn(place);
  const nth = row && row !== el ? buttonsOf(row).indexOf(el) : -1;
  return `${row ? "l" : "n"}.${all.indexOf(row ?? el)}.${all.length}${nth < 0 ? "" : `.${nth}`}`;
}

/** Its name within its part. */
function nameOf(el: Element): string {
  const { spot } = (el as HTMLElement).dataset;
  if (spot) return spot;
  if (guarded(el)) return countOf(el);
  const row = el.closest<HTMLElement>("[data-key]");
  if (row) {
    const name = `s.${number(row.dataset.key ?? "")}`;
    const nth = el === row ? -1 : [...row.querySelectorAll("button, a")].indexOf(el);
    return nth < 0 ? name : `${name}.${nth}`;
  }
  return `w.${number(`${el.tagName} ${wordsOf(el)}`)}`;
}

/** The name of what was pressed there; null for what the others do not have. */
export function placeOf(target: Element): string | null {
  const el = target.closest(THINGS);
  if (!el?.closest(".sd") || el.closest(OWN)) return null;
  const part = PARTS.find(([, where]) => el.closest(where))?.[0];
  if (!part) return null;
  const pane = el.closest(".pane");
  return pane ? `${part}/${screenOf(pane, !!el.closest("li"))}/${nameOf(el)}` : `${part}/${nameOf(el)}`;
}

/** A name that is only a place: see `countOf`. */
const COUNTED = /\/[ln]\.\d+\.\d+(\.\d+)?$/;
const drawn = (el: Element) => el.getClientRects().length > 0;
const isScreen = (pane: Element, screen: string) => screen === screenOf(pane, false) || screen === screenOf(pane, true);
/** What was found for a name is still that. Its words may have changed, as
 *  those of a switch do when it is pressed. */
export function stays(el: Element, spot: string): boolean {
  if (!el.isConnected) return false;
  const [part, screen] = spot.split("/");
  const pane = el.closest(".pane");
  if (part === "pane" && (!pane || !isScreen(pane, screen))) return false;
  return !COUNTED.test(spot) || placeOf(el) === spot;
}
/**
 * The thing of this name, where it was found before as `el` in `group`. A place
 * in a list says nothing of the song there: when the list is made anew, the same
 * place has another one. So with its song a thing is gone, and null. `hidden` as
 * in `findSpot`.
 */
export function findAgain(spot: string, el: Element | null, group: Element | null, hidden = false): Element | null {
  if (el && stays(el, spot) && (hidden || drawn(el))) return el;
  const next = findSpot(spot, hidden);
  if (!next || !COUNTED.test(spot)) return next;
  // It is on the page still, but at another place.
  if (!group && el?.isConnected && placeOf(el) !== spot) return null;
  return group && groupOf(next) !== group ? null : next;
}
/** The same thing on this page, or its song; null when it is not here.
 *  `hidden`: also where it is not drawn. */
export function findSpot(spot: string, hidden = false): Element | null {
  const [part, ...rest] = spot.split("/");
  const name = rest.pop() ?? "";
  const page = document.querySelector(".sd");
  const own = PARTS.find(([id]) => id === part);
  if (!page || !own || !name) return null;
  const seen = (el: Element) => hidden || drawn(el);
  let places = [...page.querySelectorAll(own[1])].filter(seen);
  if (part === "pane") places = places.filter((pane) => isScreen(pane, rest[0]));
  const counted = /^([ln])\.(\d+)\.(\d+)(?:\.(\d+))?$/.exec(name);
  if (counted) {
    const [, kind, i, many, nth] = counted;
    for (const place of places) {
      const all = kind === "l" ? rowsIn(place) : looseIn(place);
      const el = all.length === Number(many) ? all[Number(i)] : undefined;
      const button = el && nth ? buttonsOf(el)[Number(nth)] : undefined;
      for (const one of [button, el]) if (one && !one.closest(OWN) && seen(one)) return one;
    }
    return null;
  }
  const look = (among: Element[], wanted: string) => {
    for (const place of among) {
      for (const el of place.querySelectorAll(THINGS)) if (!el.closest(OWN) && nameOf(el) === wanted && seen(el)) return el;
    }
    return null;
  };
  const song = /^s\.[a-z0-9]+(?=\.)/.exec(name)?.[0];
  const among = (where: Element[]) => look(where, name) ?? (song ? look(where, song) : null);
  // What is in another part here, as a button of the player; but a pane is a page.
  return among(places) ?? (part === "pane" ? null : among([page]));
}
