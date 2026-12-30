/**
 * presence/{code}/hands/{id}: what a hand on the record player is doing.
 * The documents are made by the dashboard's own code (frontend/src/lib/hands.ts),
 * so that the bounds there and the bounds in firestore.rules cannot part.
 */

import { describe, expect, it } from "vitest";
import { collection, deleteDoc, doc, serverTimestamp, setDoc, Timestamp } from "firebase/firestore";
import { LONGEST, MOST_PLACES, fromWire, toWire, type Signal } from "../../frontend/src/lib/hands";
import { SESSION_CODE, admin, anon, asUser, assertFails, assertSucceeds, firstSnapshot } from "./helpers";

const ANON_ID = "anon_3f2b8c1e-9d4a-4f6b-8a1c-0e5d7b9a2c41";
const hands = (db: ReturnType<typeof anon>) => collection(db, "presence", SESSION_CODE, "hands");
const disc: Signal = {
  kind: "disc", tab: "abcd1234", turn: 1, done: false, zone: "record", x: 0.2, y: -0.4, to: 0, from: -1,
  song: { title: "Blueming", artist: "IU", url: "https://www.youtube.com/watch?v=D1PvIWdJ8xo", thumbnail: "https://i.ytimg.com/vi/D1PvIWdJ8xo/mqdefault.jpg" },
};
const sent = (signal: Signal, extra: Record<string, unknown> = {}) => ({ ...toWire(signal), at: serverTimestamp(), ...extra });

describe("hands on the record player", () => {
  it.each<Signal>([
    disc,
    { ...disc, zone: "crate", x: -1, y: 1, to: MOST_PLACES, from: MOST_PLACES, done: true },
    { ...disc, song: { title: "t".repeat(900), artist: "a".repeat(900), url: "u".repeat(LONGEST.url), thumbnail: "" } },
    { ...disc, zone: "list", x: 0, y: 0, to: 3, from: 1 },
    { ...disc, zone: "out", x: 0, y: 0, to: 0, from: 1 },
    { kind: "dial", tab: "a", turn: 2, done: false, value: 0 },
    { kind: "dial", tab: "a", turn: 2, done: true, value: 100 },
    { kind: "arm", tab: "a", turn: 3, done: false, value: 0.333333, arm: -1 },
    { kind: "arm", tab: "a", turn: 3, done: false, value: 1, arm: 47.4 },
  ])("useHands.ts: a visitor tells the others, again, and takes it back (%#)", async (signal) => {
    const ref = doc(hands(anon()), ANON_ID);
    await assertSucceeds(setDoc(ref, sent(signal)));
    await assertSucceeds(setDoc(ref, sent({ ...signal, turn: signal.turn + 1 })));
    await assertSucceeds(deleteDoc(ref));
  });

  it("useHands.ts: a signed-in person writes under their own id", async () => {
    await assertSucceeds(setDoc(doc(hands(asUser("alice")), "alice"), sent(disc)));
    await assertSucceeds(deleteDoc(doc(hands(asUser("alice")), "alice")));
  });

  it("useHands.ts: anyone on the session hears it, as it was said", async () => {
    await setDoc(doc(hands(admin()), "alice"), sent(disc));
    const snap = await assertSucceeds(firstSnapshot(hands(anon())));
    expect(fromWire(snap.docs[0].data())).toEqual(disc);
  });

  it("refuses to speak for somebody else", async () => {
    await assertFails(setDoc(doc(hands(asUser("mallory")), "alice"), sent(disc)));
    await assertFails(setDoc(doc(hands(anon()), "alice"), sent(disc)));
    await setDoc(doc(hands(admin()), "alice"), sent(disc));
    await assertFails(deleteDoc(doc(hands(asUser("mallory")), "alice")));
    await assertFails(deleteDoc(doc(hands(anon()), "alice")));
  });

  it.each<[string, Record<string, unknown>]>([
    ["another field", { note: "hello" }],
    ["another kind", { kind: "cursor" }],
    ["a position off the player", { x: 1.5 }],
    ["a position that is no number", { y: "0" }],
    ["a place that is no place", { to: -1 }],
    ["a place beyond any queue", { to: MOST_PLACES + 1 }],
    ["half a place", { from: 0.5 }],
    ["a zone that is none", { zone: "page" }],
    ["a title too long", { title: "t".repeat(LONGEST.title + 1) }],
    ["a link too long", { url: "u".repeat(LONGEST.url + 1) }],
    ["a title that is no text", { title: { a: 1 } }],
    ["no page", { tab: "" }],
    ["a page's name too long", { tab: "x".repeat(LONGEST.tab + 1) }],
    ["a time of its own", { at: Timestamp.fromMillis(0) }],
    ["done as a word", { done: "yes" }],
  ])("refuses %s", async (_what, extra) => {
    await assertFails(setDoc(doc(hands(anon()), ANON_ID), sent(disc, extra)));
  });

  it("refuses a volume louder than all, and an arm turned round", async () => {
    const ref = doc(hands(anon()), ANON_ID);
    const dial: Signal = { kind: "dial", tab: "a", turn: 1, done: false, value: 50 };
    const arm: Signal = { kind: "arm", tab: "a", turn: 1, done: false, value: 0.5, arm: 20 };
    await assertFails(setDoc(ref, sent(dial, { value: 101 })));
    await assertFails(setDoc(ref, sent(dial, { title: "smuggled" })));
    await assertFails(setDoc(ref, sent(arm, { arm: 180 })));
    await assertFails(setDoc(ref, sent(arm, { value: 2 })));
  });
});
