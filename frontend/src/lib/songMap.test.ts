import { describe, expect, it } from "vitest";
import type { CatalogTrack, MusicHistoryEntry } from "../types";
import {
  joinSongs, parsePlaces, parseRegions, playsOf, predictSongs, reasons, searchSongs,
} from "./songMap";

const track = (id: number, over: Partial<CatalogTrack> = {}): CatalogTrack => ({
  id, title: `Song ${id}`, artist: `Artist ${id}`, origin: "growth", state: "ready", addedAt: 0,
  url: `https://youtu.be/${id}`, ...over,
});
const place = (id: number, closest: [number, number][] = []) => ({
  id, x: 0, y: 0, region: 0,
  closest: closest.map(([other, similarity]) => ({ id: other, similarity, sound: false })),
});
const entry = (over: Partial<MusicHistoryEntry>) =>
  ({ id: "h", title: "", artist: "", url: "", playCount: 1, ...over }) as MusicHistoryEntry;

describe("reading the bot's answer", () => {
  it("reads places and drops what is not one", () => {
    expect(parsePlaces([[7, 10, 20, 1, [[8, 64, 1], ["x", 3], [9]]], [1, "a", 2, 0, []], null, 5])).toEqual([
      { id: 7, x: 10, y: 20, region: 1, closest: [{ id: 8, similarity: 64, sound: true }] },
    ]);
    for (const bad of [undefined, 4, "{", "{}"]) expect(parsePlaces(bad)).toEqual([]);
    // A region keeps its number even when it is unreadable: places point to it.
    expect(parseRegions([null, { name: "jazz", x: 1, y: 2, songs: 3 }])).toHaveLength(2);
  });

  it("leaves out songs only one of the two lists knows", () => {
    const songs = joinSongs([place(1, [[9, 90], [2, 80]]), place(9), place(2)], [track(1), track(2)]);
    expect(songs.map((s) => s.track.id)).toEqual([1, 2]);
    expect(songs[0].closest).toEqual([{ index: 1, similarity: 80, sound: false }]);
  });
});

describe("searching", () => {
  const songs = joinSongs(
    [place(1, [[2, 90], [3, 50]]), place(2, [[3, 70]]), place(3), place(4)],
    [track(1, { about: "Slow rain." }), track(2, { moods: ["rainy day"] }), track(3), track(4)],
  );

  it("lights what matches and, best first, what is close to it", () => {
    // Song 3 is close to both; its closer friend is the reason given.
    expect(searchSongs(songs, "rain")).toEqual({
      matches: [0, 1], related: [{ index: 2, because: 1 }],
    });
    expect(searchSongs(songs, "  ")).toEqual({ matches: [], related: [] });
  });
});

describe("what a server might like", () => {
  const songs = joinSongs(
    [place(1, [[2, 90], [3, 60]]), place(2, [[1, 90]]), place(3), place(4, [[5, 60]]), place(5)],
    [1, 2, 3, 4, 5].map((id) => track(id)),
  );

  it("finds the plays by link, or by name when the link differs", () => {
    const plays = playsOf(songs, [
      entry({ url: "https://youtu.be/1", playCount: 3 }),
      entry({ url: "https://youtu.be/other", title: "song 4", artist: "ARTIST 4", playCount: 2 }),
      entry({ url: "https://youtu.be/unknown", title: "Else" }),
    ]);
    expect([...plays]).toEqual([[0, 3], [3, 2]]);
  });

  it("suggests what is closest to what is played most, never what was played", () => {
    expect(predictSongs(songs, new Map([[0, 1], [3, 50]]))).toMatchObject([
      { index: 4, because: 3 }, { index: 1, because: 0 }, { index: 2, because: 0 },
    ]);
    // Played too, only not among the most played.
    expect(predictSongs(songs, new Map([[0, 1]]), new Map([[1, 1]])).map((s) => s.index)).toEqual([2]);
    expect(predictSongs(songs, new Map([[0, 5], [1, 5]])).map((s) => s.index)).toEqual([2]);
    expect(predictSongs(songs, new Map())).toEqual([]);
  });
});

it("says why two songs are close, never more than three reasons, never none", () => {
  const a = track(1, { artist: "IU", genres: ["k-pop"], moods: ["calm"], year: 2019 });
  expect(reasons(a, { ...a, id: 2, artist: "iu" }, true)).toEqual([
    "same artist", "similar sound and theme", "both k-pop",
  ]);
  expect(reasons(a, track(3), false)).toEqual(["alike overall"]);
});
