/**
 * presence/{code}/shared and /searches: the search and the player that a
 * session has in common, and what was looked for. The documents are made by
 * the dashboard's own code (frontend/src/lib/together.ts), as in hands.test.ts.
 */

import { describe, expect, it } from "vitest";
import { collection, deleteDoc, doc, serverTimestamp, setDoc, Timestamp } from "firebase/firestore";
import { SEARCH_QUERY_MAX } from "../../frontend/src/lib/limits";
import { BOXES, LONGEST, boxFromWire, boxToWire, deckToWire, searchedFromWire, searchedToWire, wordsFromWire, wordsToWire, type FoundSong } from "../../frontend/src/lib/together";
import { SESSION_CODE, admin, anon, asUser, assertFails, assertSucceeds, firstSnapshot } from "./helpers";

type Db = ReturnType<typeof anon>;
type Extra = Record<string, unknown>;
const ANON_ID = "anon_3f2b8c1e-9d4a-4f6b-8a1c-0e5d7b9a2c41";
const shared = (db: Db, what: string) => doc(db, "presence", SESSION_CODE, "shared", what);
const searches = (db: Db) => collection(db, "presence", SESSION_CODE, "searches");
const mark = (by: string) => ({ by, tab: "abcd1234", at: serverTimestamp() });
const words = (over: Extra = {}) => ({ ...wordsToWire({ text: "night drive", way: "online", caret: 5 }), ...mark(ANON_ID), ...over });
const deck = (over: Extra = {}) => ({ ...deckToWire({ folded: false, stacked: true, disc: "label" }), ...mark(ANON_ID), ...over });
const song: FoundSong = { title: "Blueming", artist: "IU", url: "https://www.youtube.com/watch?v=D1PvIWdJ8xo", thumbnail: "https://i.ytimg.com/vi/D1PvIWdJ8xo/mqdefault.jpg", duration: 217 };
const searched = (over: Extra = {}) => ({ ...searchedToWire({ words: "iu", name: "Ada", songs: [song] }), by: ANON_ID, at: serverTimestamp(), ...over });

describe("the shared view", () => {
  it("useTogether.ts: a visitor and a signed-in person write in turn", async () => {
    await assertSucceeds(setDoc(shared(anon(), "search"), words()));
    await assertSucceeds(setDoc(shared(asUser("alice"), "search"), words(mark("alice"))));
    await assertSucceeds(setDoc(shared(anon(), "player"), deck()));
    await assertSucceeds(setDoc(shared(asUser("alice"), "player"), deck({ ...mark("alice"), stacked: false, disc: "whole" })));
  });
  it("still hears a page that was opened before the player was hidden for all", async () => {
    await assertSucceeds(setDoc(shared(anon(), "player"), { stacked: true, disc: "label", ...mark(ANON_ID) }));
  });
  it.each(["", "x".repeat(SEARCH_QUERY_MAX + 50)])("useTogether.ts: however long the words are (%#)", async (text) => {
    for (const way of ["online", "similar", "recent"] as const) {
      await assertSucceeds(setDoc(shared(anon(), "search"), { ...wordsToWire({ text, way, caret: text.length }), ...mark(ANON_ID) }));
    }
  });
  it("useTogether.ts: anyone on the session hears it, as it was said", async () => {
    await setDoc(shared(admin(), "search"), words());
    const snap = await assertSucceeds(firstSnapshot(collection(anon(), "presence", SESSION_CODE, "shared")));
    expect(wordsFromWire(snap.docs[0].data())).toEqual({ text: "night drive", way: "online", caret: 5 });
  });
  it.each<[string, string, Extra]>([
    ["words in somebody else's name", "search", { by: "alice" }],
    ["a player in somebody else's name", "player", { by: "alice" }],
    ["words without a name", "search", { by: null }],
    ["words too long", "search", { text: "x".repeat(SEARCH_QUERY_MAX + 1) }],
    ["words that are none", "search", { text: 5 }],
    ["another way", "search", { way: "everywhere" }],
    ["a place outside", "search", { caret: -1 }],
    ["another field", "search", { note: "hello" }],
    ["a time of its own", "search", { at: Timestamp.fromMillis(0) }],
    ["a page's name too long", "player", { tab: "x".repeat(17) }],
    ["another record", "player", { disc: "square" }],
    ["half a queue", "player", { stacked: 0.5 }],
    ["half a player", "player", { folded: 0.5 }],
  ])("refuses %s", async (_what, which, over) => {
    await assertFails(setDoc(shared(anon(), which), which === "search" ? words(over) : deck(over)));
  });
  it.each(BOXES)("useTogether.ts: what is open or typed on the page (%s)", async (box) => {
    await assertSucceeds(setDoc(shared(anon(), box), { ...boxToWire("x".repeat(SEARCH_QUERY_MAX + 50)), ...mark(ANON_ID) }));
    await assertSucceeds(setDoc(shared(asUser("alice"), box), { ...boxToWire(""), ...mark("alice") }));
    const snap = await assertSucceeds(firstSnapshot(collection(anon(), "presence", SESSION_CODE, "shared")));
    expect(boxFromWire(snap.docs[0].data())).toBe("");
  });
  it.each<[string, Extra]>([
    ["in somebody else's name", { by: "alice" }], ["that is no text", { value: 5 }], ["too long", { value: "x".repeat(SEARCH_QUERY_MAX + 1) }],
    ["with more in it", { note: "x" }], ["with a time of its own", { at: Timestamp.fromMillis(0) }],
  ])("refuses a page %s", async (_what, over) => {
    await assertFails(setDoc(shared(anon(), "page"), { ...boxToWire("queue"), ...mark(ANON_ID), ...over }));
  });
  it("refuses other documents, one in place of the other, and to take them away", async () => {
    await assertFails(setDoc(shared(anon(), "notes"), words()));
    await assertFails(setDoc(shared(anon(), "player"), words()));
    await setDoc(shared(admin(), "search"), words());
    await assertFails(deleteDoc(shared(anon(), "search")));
  });
});

describe("what was searched for", () => {
  it("useSearched.ts: is kept, heard as it was said, kept again and cleared away", async () => {
    await assertSucceeds(setDoc(doc(searches(anon()), "abc"), searched()));
    const snap = await assertSucceeds(firstSnapshot(searches(asUser("alice"))));
    expect(searchedFromWire("abc", snap.docs[0].data(), 7)).toEqual({ id: "abc", words: "iu", name: "Ada", at: 7, songs: [song] });
    await assertSucceeds(setDoc(doc(searches(asUser("alice")), "abc"), searched({ by: "alice" })));
    await assertSucceeds(deleteDoc(doc(searches(anon()), "abc")));
  });
  it("useSearched.ts: with whatever the internet gave", async () => {
    const long = { title: "t".repeat(900), artist: "a".repeat(900), url: "u".repeat(LONGEST.url), thumbnail: "p".repeat(5000), duration: Number.NaN };
    const songs = [long, { ...long, duration: 12.7 }, song, song, song];
    await assertSucceeds(setDoc(doc(searches(anon()), "abc"), { ...searchedToWire({ words: "w".repeat(900), name: "n".repeat(300), songs }), by: ANON_ID, at: serverTimestamp() }));
  });
  it.each<[string, Extra]>([
    ["one in somebody else's name", { by: "alice" }],
    ["one without words", { words: "" }],
    ["one without songs", { songs: [] }],
    ["one with many songs", { songs: [song, song, song, song] }],
    ["one with a song that is none", { songs: [song, "x"] }],
    ["one with more about a song", { songs: [song, song, { ...song, lyrics: "la" }] }],
    ["one with a long title", { songs: [{ ...song, title: "t".repeat(301) }] }],
    ["one with a note", { note: "x" }],
    ["one with a time of its own", { at: Timestamp.fromMillis(0) }],
  ])("refuses %s", async (_what, over) => {
    await assertFails(setDoc(doc(searches(anon()), "abc"), searched(over)));
  });
});
