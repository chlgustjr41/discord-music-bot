/**
 * The map of songs (SongMap.tsx) and what follows from it: reading the bot's
 * pages, searching, why two songs are close, and what a server might like.
 * Pure — no Firestore. The closest songs of each song come from the bot
 * (services/bot/src/jacky/catalog/songmap.py); everything here is worked out
 * in the browser, so it follows every keystroke and every play.
 */

import type { CatalogTrack, MusicHistoryEntry } from "../types";
import { matchesSearch } from "./catalogTracks";

/** Places on the map run from 0 to this, both ways. */
export const MAP_SIZE = 1000;

export interface MapRegion {
  name: string;
  x: number;
  y: number;
  songs: number;
}

export interface SongPlace {
  id: number;
  x: number;
  y: number;
  region: number;
  closest: { id: number; similarity: number; sound: boolean }[];
}

/** A song on the map. `closest` points into the same list, closest first. */
export interface MapSong {
  track: CatalogTrack;
  x: number;
  y: number;
  region: number;
  closest: { index: number; similarity: number; sound: boolean }[];
}

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

function parseList(json: unknown): unknown[] {
  if (typeof json !== "string") return [];
  try {
    const rows: unknown = JSON.parse(json);
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

export function parseRegions(json: unknown): MapRegion[] {
  return parseList(json).map((r) => {
    const { name, x, y, songs } = (r ?? {}) as Partial<MapRegion>;
    return {
      name: typeof name === "string" ? name : "",
      x: isNumber(x) ? x : 0,
      y: isNumber(y) ? y : 0,
      songs: isNumber(songs) ? songs : 0,
    };
  });
}

/** One page: [id, x, y, region, [[id, similarity, 1 if by sound], …]] rows. */
export function parsePlaces(json: unknown): SongPlace[] {
  return parseList(json).flatMap((row) => {
    if (!Array.isArray(row)) return [];
    const [id, x, y, region, closest] = row as unknown[];
    if (!isNumber(id) || !isNumber(x) || !isNumber(y) || !isNumber(region)) return [];
    return [{
      id, x, y, region,
      closest: (Array.isArray(closest) ? closest : []).flatMap((c) =>
        Array.isArray(c) && isNumber(c[0]) && isNumber(c[1])
          ? [{ id: c[0], similarity: c[1], sound: c[2] === 1 }]
          : [],
      ),
    }];
  });
}

/** The places of the songs that are on the list too, with their tracks. The
 *  two are published apart, so for a while one may know a song first. */
export function joinSongs(places: SongPlace[], tracks: CatalogTrack[]): MapSong[] {
  const known = new Map(tracks.map((t) => [t.id, t]));
  const listed = places.filter((p) => known.has(p.id));
  const index = new Map(listed.map((p, i) => [p.id, i]));
  return listed.map(({ id, closest, ...place }) => ({
    ...place,
    track: known.get(id)!,
    closest: closest.flatMap(({ id: other, ...rest }) => {
      const at = index.get(other);
      return at === undefined ? [] : [{ index: at, ...rest }];
    }),
  }));
}

/** What is lit on the map: songs, the songs close to them, and the lines
 *  from the first to the second. `related` has the best first. */
export interface Lit {
  matches: number[];
  related: { index: number; because: number }[];
}

const RELATED_PER_SONG = 3;
const MAX_RELATED = 60;

/** The songs a search finds, and the ones closest to those. */
export function searchSongs(songs: MapSong[], search: string): Lit {
  if (!search.trim()) return { matches: [], related: [] };
  const matches = songs.flatMap((song, i) => (matchesSearch(song.track, search) ? [i] : []));
  const found = new Set(matches);
  const best = new Map<number, { because: number; similarity: number }>();
  for (const from of matches) {
    for (const { index, similarity } of songs[from].closest.slice(0, RELATED_PER_SONG)) {
      if (found.has(index) || similarity <= (best.get(index)?.similarity ?? -1)) continue;
      best.set(index, { because: from, similarity });
    }
  }
  return { matches, related: ranked(best, ({ similarity }) => similarity) };
}

function ranked<T extends { because: number }>(best: Map<number, T>, score: (value: T) => number) {
  return [...best]
    .sort(([a, x], [b, y]) => score(y) - score(x) || a - b)
    .slice(0, MAX_RELATED)
    .map(([index, { because }]) => ({ index, because }));
}

const nameKey = (title: string, artist: string | undefined) =>
  `${title.trim().toLowerCase()}|${(artist ?? "").trim().toLowerCase()}`;

/** How often this server played each song on the map: position -> times. */
export function playsOf(songs: MapSong[], history: MusicHistoryEntry[]): Map<number, number> {
  const byUrl = new Map<string, number>();
  const byName = new Map<string, number>();
  songs.forEach(({ track }, i) => {
    if (track.url) byUrl.set(track.url, i);
    byName.set(nameKey(track.title, track.artist), i);
  });
  const plays = new Map<number, number>();
  for (const { url, title, artist, playCount } of history) {
    const at = byUrl.get(url) ?? byName.get(nameKey(title ?? "", artist));
    if (at !== undefined) plays.set(at, (plays.get(at) ?? 0) + (playCount || 1));
  }
  return plays;
}

/**
 * Songs this server has not played that lie closest to what it plays. Each
 * song played speaks for its closest songs, louder the closer they are and
 * the more often it was played (by its logarithm: the hundredth play says
 * less than the second). `because` is the one that spoke loudest.
 */
export function predictSongs(songs: MapSong[], plays: Map<number, number>): Lit["related"] {
  const best = new Map<number, { because: number; loudest: number; total: number }>();
  for (const [from, count] of plays) {
    for (const { index, similarity } of songs[from].closest) {
      if (plays.has(index)) continue;
      const voice = Math.log1p(count) * (similarity / 100) ** 2;
      const so = best.get(index) ?? { because: from, loudest: 0, total: 0 };
      so.total += voice;
      if (voice > so.loudest) Object.assign(so, { because: from, loudest: voice });
      best.set(index, so);
    }
  }
  return ranked(best, ({ total }) => total);
}

export const playsText = (count: number) => `${count.toLocaleString("en-US")} ${count === 1 ? "play" : "plays"}`;

const lower = (value: string | undefined) => (value ?? "").trim().toLowerCase();

function shared(a: string[] | undefined, b: string[] | undefined): string[] {
  return (a ?? []).filter((tag) => (b ?? []).includes(tag));
}

/** Why two songs are close, in words, the most telling first. */
export function reasons(a: CatalogTrack, b: CatalogTrack, sound: boolean): string[] {
  const out: string[] = [];
  if (a.artist && lower(a.artist) === lower(b.artist)) out.push("same artist");
  if (sound) out.push("similar sound and theme");
  const genres = shared(a.genres, b.genres);
  if (genres.length) out.push(`both ${genres.slice(0, 2).join(", ")}`);
  const moods = shared(a.moods, b.moods);
  if (moods.length) out.push(`both feel ${moods.slice(0, 2).join(", ")}`);
  if (a.year && b.year && Math.abs(a.year - b.year) <= 2) out.push("from the same years");
  return out.length ? out.slice(0, 3) : ["alike overall"];
}

/** The reasons of a song and one of the songs it is lit up with. */
export function reasonsFor(songs: MapSong[], from: number, to: number): string[] {
  const link = songs[from].closest.find((c) => c.index === to);
  return reasons(songs[from].track, songs[to].track, link?.sound ?? false);
}

/** The most played tags of one kind: [tag, plays], most first. */
export function favourites(
  songs: MapSong[],
  plays: Map<number, number>,
  kind: "genres" | "moods",
  most = 3,
): [string, number][] {
  const totals = new Map<string, number>();
  for (const [at, count] of plays) {
    for (const tag of songs[at].track[kind] ?? []) totals.set(tag, (totals.get(tag) ?? 0) + count);
  }
  return [...totals].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, most);
}

/** Artists by plays: [name, plays], most first. */
export function topArtists(history: MusicHistoryEntry[]): [string, number][] {
  const totals = new Map<string, number>();
  for (const { artist, playCount } of history) {
    const name = artist?.trim();
    if (name) totals.set(name, (totals.get(name) ?? 0) + (playCount || 1));
  }
  return [...totals].sort((a, b) => b[1] - a[1]);
}
