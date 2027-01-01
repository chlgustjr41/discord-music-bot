/**
 * What everybody on the dashboard has in common while "Shared view" is on: the
 * tab they are on, what the player shows, and what is typed and chosen there.
 *
 * One small document for each (`presence/{code}/shared/{what}`), and one for
 * each search that was made (`presence/{code}/searches/{id}`).
 * Anybody with the page open can write them, so nothing in them is believed:
 * it is cut to size here. Free of Firebase, like lib/hands.ts.
 */
import { SEARCH_QUERY_MAX } from "./limits";

/** Where the words are looked for. */
export type Way = "online" | "similar" | "recent";
export const WAYS: readonly Way[] = ["online", "similar", "recent"];

export interface Words {
  text: string;
  way: Way;
  /** Where in the text its writer is. */
  caret: number;
}
export interface Deck {
  /** It is hidden: one line at the top is left of it. */
  folded: boolean;
  /** The queue is pulled up, in place of the record. */
  stacked: boolean;
  /** Where the song's picture is on the record. */
  disc: "label" | "whole";
}

type Data = Record<string, unknown>;
const text = (value: unknown, most: number) => (typeof value === "string" ? value.slice(0, most) : "");

export const wordsToWire = ({ text: said, way, caret }: Words): Data => {
  const cut = said.slice(0, SEARCH_QUERY_MAX);
  return { text: cut, way, caret: Math.max(0, Math.min(cut.length, Math.round(caret))) };
};
export function wordsFromWire(data: Data | undefined): Words | null {
  if (typeof data?.text !== "string") return null;
  const said = text(data.text, SEARCH_QUERY_MAX);
  const { caret } = data;
  return {
    text: said, way: WAYS.find((w) => w === data.way) ?? "online",
    caret: typeof caret === "number" && caret >= 0 ? Math.min(said.length, Math.round(caret)) : said.length,
  };
}
export const deckToWire = ({ folded, stacked, disc }: Deck): Data => ({ folded, stacked, disc });
/** `folded`: how it is here. A page from before there was this says nothing of it. */
export const deckFromWire = (data: Data | undefined, folded = false): Deck | null =>
  typeof data?.stacked === "boolean" ? { folded: typeof data.folded === "boolean" ? data.folded : folded, stacked: data.stacked, disc: data.disc === "whole" ? "whole" : "label" } : null;

// ── the tab, and what is typed and chosen on it ───────────────────────

/** The parts of the page that are one text each, in documents of these names:
 *  the same list as in firestore.rules. */
export const BOXES = ["page", "shelf", "group", "happened", "taste", "map", "ours", "word", "bot", "filter"] as const;
export type Box = (typeof BOXES)[number];
export const isBox = (what: string): what is Box => BOXES.some((box) => box === what);
export const boxToWire = (value: string): Data => ({ value: value.slice(0, SEARCH_QUERY_MAX) });
export const boxFromWire = (data: Data | undefined): string | null =>
  typeof data?.value === "string" ? text(data.value, SEARCH_QUERY_MAX) : null;

// ── what was looked for ────────────────────────────────────────────────

/** A song that was found, with what is needed to show and add it. */
export interface FoundSong {
  title: string;
  artist: string;
  url: string;
  thumbnail: string;
  duration: number;
}
export interface Searched {
  id: string;
  words: string;
  /** Whose search it was: the name they add songs under. */
  name: string;
  at: number;
  songs: FoundSong[];
}

/** The same bounds as in firestore.rules. */
export const LONGEST = { name: 100, title: 300, artist: 300, url: 2048, thumbnail: 2048 } as const;
export const SONGS_EACH = 3;

export const searchedToWire = ({ words, name, songs }: Pick<Searched, "words" | "name" | "songs">): Data => ({
  words: words.slice(0, SEARCH_QUERY_MAX), name: name.slice(0, LONGEST.name),
  songs: songs.filter((s) => s.url && s.url.length <= LONGEST.url).slice(0, SONGS_EACH).map((s) => ({
    title: text(s.title, LONGEST.title), artist: text(s.artist, LONGEST.artist), url: s.url,
    // Cut short, a link would lead somewhere else.
    thumbnail: s.thumbnail?.length <= LONGEST.thumbnail ? s.thumbnail : "",
    duration: Number.isFinite(s.duration) ? Math.max(0, Math.round(s.duration)) : 0,
  })),
});
export function searchedFromWire(id: string, data: Data, at: number): Searched | null {
  const words = text(data.words, SEARCH_QUERY_MAX).trim();
  if (!words || !Array.isArray(data.songs)) return null;
  const songs = data.songs.slice(0, SONGS_EACH).flatMap((one: unknown): FoundSong[] => {
    if (!one || typeof one !== "object") return [];
    const song = one as Data;
    const url = text(song.url, LONGEST.url);
    return url ? [{
      title: text(song.title, LONGEST.title) || "A song", artist: text(song.artist, LONGEST.artist), url,
      thumbnail: text(song.thumbnail, LONGEST.thumbnail),
      duration: typeof song.duration === "number" && song.duration > 0 ? song.duration : 0,
    }] : [];
  });
  return songs.length ? { id, words, name: text(data.name, LONGEST.name), at, songs } : null;
}
