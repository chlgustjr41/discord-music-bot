import { describe, expect, it } from "vitest";
import { SEARCH_QUERY_MAX } from "./limits";
import { SONGS_EACH, deckFromWire, deckToWire, searchedFromWire, searchedToWire, wordsFromWire, wordsToWire } from "./together";

const song = { title: "Blueming", artist: "IU", url: "https://youtu.be/D1PvIWdJ8xo", thumbnail: "", duration: 217 };

describe("what everybody has in common", () => {
  it("arrives as it was sent", () => {
    const words = { text: "night drive", way: "similar", caret: 5 } as const;
    expect(wordsFromWire(wordsToWire(words))).toEqual(words);
    const deck = { folded: true, stacked: true, disc: "whole" } as const;
    expect(deckFromWire(deckToWire(deck))).toEqual(deck);
    expect(searchedFromWire("a", searchedToWire({ words: "iu", name: "Ada", songs: [song] }), 5)).toEqual({ id: "a", words: "iu", name: "Ada", at: 5, songs: [song] });
  });
  it("believes nothing that a stranger wrote", () => {
    for (const data of [undefined, {}, { text: 5 }, { text: null }]) expect(wordsFromWire(data)).toBeNull();
    for (const data of [undefined, {}, { stacked: "yes" }]) expect(deckFromWire(data)).toBeNull();
    for (const data of [{}, { words: "x" }, { words: "x", songs: "y" }, { words: "  ", songs: [song] }, { words: "x", songs: [null, 5, {}] }]) {
      expect(searchedFromWire("a", data, 1)).toBeNull();
    }
    expect(wordsFromWire({ text: "abc", way: "elsewhere", caret: 99 })).toEqual({ text: "abc", way: "online", caret: 3 });
    expect(wordsFromWire({ text: "x".repeat(9000), caret: -4 })?.text).toHaveLength(SEARCH_QUERY_MAX);
    expect(deckFromWire({ stacked: false, disc: "square" })).toEqual({ folded: false, stacked: false, disc: "label" });
    expect(deckFromWire({ stacked: false, disc: "label", folded: "no" }, true)?.folded).toBe(true);
    const many = searchedFromWire("a", { words: "x", name: 5, songs: [{ url: "u", title: 7, duration: -2 }, song, song, song] }, 1)!;
    expect(many.songs).toHaveLength(SONGS_EACH);
    expect(many.songs[0]).toEqual({ url: "u", title: "A song", artist: "", thumbnail: "", duration: 0 });
  });
  it("leaves the player hidden where an older page says nothing of that", () => {
    expect(deckFromWire({ stacked: true, disc: "label" }, true)).toEqual({ folded: true, stacked: true, disc: "label" });
    expect(deckFromWire({ stacked: true, disc: "label", folded: false }, true)?.folded).toBe(false);
  });
  it("leaves out a song whose link would have to be cut", () => {
    const { songs } = searchedToWire({ words: "x", name: "", songs: [{ ...song, url: "u".repeat(3000) }, { ...song, thumbnail: "p".repeat(3000) }] });
    expect(songs).toEqual([song]);
  });
});
