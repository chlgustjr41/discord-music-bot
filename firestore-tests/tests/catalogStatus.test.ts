/**
 * catalogStatus/global and /jobs: what the bot writes about the song catalog
 * (how many songs, what arrived lately, how web searches are rationed; how
 * each job's last requested run went). The same for every server. Clients may
 * `get` them by name; nothing else. The songs themselves are not in Firestore:
 * catalogTracks, where a bot once copied them, stays closed.
 */

import { beforeEach, describe, expect, it } from "vitest";
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  updateDoc,
} from "firebase/firestore";
import { admin, anon, asUser, assertFails, assertSucceeds, firstSnapshot } from "./helpers";

const status = {
  songs: 1200,
  playable: 900,
  described: 850,
  grown: 400,
  confirmed: 30,
  rejected: 4,
  addedLately: 60,
  recent: [{ title: "Ditto", artist: "NewJeans" }],
  schedule: {
    keywordsEnabled: true,
    intervalHours: 168,
    dailySearches: 2,
    searchesToday: 1,
    perServerLimit: 10,
  },
  builtinKeywords: [],
  playlists: [],
  updatedAt: serverTimestamp(),
};

beforeEach(async () => {
  await setDoc(doc(admin(), "catalogStatus", "global"), status);
  await setDoc(doc(admin(), "catalogStatus", "internal"), { secret: true });
});

describe("catalogStatus", () => {
  it.each([
    ["signed out", () => anon()],
    ["signed in", () => asUser("alice")],
  ])("useCatalogStatus.ts: live listen on the one document (%s)", async (_who, db) => {
    const snap = await assertSucceeds(firstSnapshot(doc(db(), "catalogStatus", "global")));
    expect(snap.data()?.songs).toBe(1200);
    await assertSucceeds(getDoc(doc(db(), "catalogStatus", "global")));
  });

  it.each([
    ["signed out", () => anon()],
    ["signed in", () => asUser("mallory")],
  ])("nothing else in the collection can be read, and it cannot be listed (%s)", async (_who, db) => {
    await assertFails(getDoc(doc(db(), "catalogStatus", "internal")));
    await assertFails(getDoc(doc(db(), "catalogStatus", "does-not-exist")));
    await assertFails(getDocs(collection(db(), "catalogStatus")));
  });

  it.each([
    ["signed out", () => anon()],
    ["signed in", () => asUser("mallory")],
  ])("no client can write it (%s)", async (_who, db) => {
    const ref = doc(db(), "catalogStatus", "global");
    await assertFails(setDoc(ref, { ...status, songs: 1 }));
    await assertFails(updateDoc(ref, { "schedule.dailySearches": 1000 }));
    await assertFails(deleteDoc(ref));
    await assertFails(setDoc(doc(db(), "catalogStatus", "mine"), { a: 1 }));
    await assertFails(setDoc(doc(db(), "catalogStatus", "global", "nested", "x"), { a: 1 }));
  });
});

describe("catalogStatus/jobs", () => {
  it.each([
    ["signed out", () => anon()],
    ["signed in", () => asUser("mallory")],
  ])("can be read by name, never written (%s)", async (_who, db) => {
    await setDoc(doc(admin(), "catalogStatus", "jobs"), { jobs: {} });
    const ref = doc(db(), "catalogStatus", "jobs");
    await assertSucceeds(getDoc(ref));
    await assertSucceeds(firstSnapshot(ref));
    await assertFails(setDoc(ref, { jobs: { x: 1 } }));
    await assertFails(updateDoc(ref, { jobs: { x: 1 } }));
    await assertFails(deleteDoc(ref));
  });
});

describe("the catalog's songs", () => {
  it.each([
    ["signed out", () => anon()],
    ["signed in", () => asUser("mallory")],
  ])("cannot be read, listed or written, even if a copy is left (%s)", async (_who, db) => {
    for (const id of ["index", "p0"]) {
      await setDoc(doc(admin(), "catalogTracks", id), { tracks: "[]" });
      await assertFails(getDoc(doc(db(), "catalogTracks", id)));
      await assertFails(setDoc(doc(db(), "catalogTracks", id), { tracks: "[1]" }));
    }
    await assertFails(getDocs(collection(db(), "catalogTracks")));
  });
});
