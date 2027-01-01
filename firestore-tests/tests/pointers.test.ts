/**
 * presence/{code}/pointers/{id}: what a person pressed last. The documents are
 * made by the dashboard's own code (frontend/src/lib/pointers.ts), as in
 * hands.test.ts.
 */

import { describe, expect, it } from "vitest";
import { collection, deleteDoc, doc, serverTimestamp, setDoc, Timestamp } from "firebase/firestore";
import { fromWire, toWire, type Pointer } from "../../frontend/src/lib/pointers";
import { SESSION_CODE, admin, anon, asUser, assertFails, assertSucceeds, firstSnapshot } from "./helpers";

const ANON_ID = "anon_3f2b8c1e-9d4a-4f6b-8a1c-0e5d7b9a2c41";
const pointers = (db: ReturnType<typeof anon>) => collection(db, "presence", SESSION_CODE, "pointers");
const at: Pointer = { spot: "pane/1a2b3c/s.1x2y3z.2", n: 7, holds: false, moves: true, tab: "abcd1234" };
const sent = (over: Record<string, unknown> = {}) => ({ ...toWire(at), at: serverTimestamp(), ...over });

describe("pointers", () => {
  it("usePointers.ts: a visitor and a signed-in person tell where they are, again, and leave", async () => {
    for (const [db, id] of [[anon(), ANON_ID], [asUser("alice"), "alice"]] as const) {
      const ref = doc(pointers(db), id);
      await assertSucceeds(setDoc(ref, sent()));
      await assertSucceeds(setDoc(ref, { ...toWire({ ...at, spot: "find/search", n: 1005, holds: true }), at: serverTimestamp() }));
      await assertSucceeds(deleteDoc(ref));
    }
  });
  it("usePointers.ts: anyone on the session hears it, as it was said", async () => {
    await setDoc(doc(pointers(admin()), "alice"), sent());
    const snap = await assertSucceeds(firstSnapshot(pointers(anon())));
    expect(fromWire(snap.docs[0].data())).toEqual(at);
  });
  it("still hears a page that was opened before pointers had a fixed place, and one that is nowhere", async () => {
    await assertSucceeds(setDoc(doc(pointers(anon()), ANON_ID), { spot: "tabs/a", x: 0.2, y: 0.9, holds: false, moves: false, tab: "abcd", at: serverTimestamp() }));
    await assertSucceeds(setDoc(doc(pointers(anon()), ANON_ID), sent({ spot: "" })));
  });
  it("refuses to speak for somebody else", async () => {
    await assertFails(setDoc(doc(pointers(asUser("mallory")), "alice"), sent()));
    await assertFails(setDoc(doc(pointers(anon()), "alice"), sent()));
    await setDoc(doc(pointers(admin()), "alice"), sent());
    await assertFails(deleteDoc(doc(pointers(asUser("mallory")), "alice")));
  });
  it.each<[string, Record<string, unknown>]>([
    ["another field", { note: "hello" }], ["words in the name", { spot: "Blueming – IU" }], ["a long name", { spot: "x".repeat(65) }],
    ["a press without end", { n: 1000 }], ["half a press", { n: 0.5 }], ["a place off the thing", { x: 1.2 }], ["half a hold", { holds: 0.5 }], ["no page", { tab: "" }], ["a time of its own", { at: Timestamp.fromMillis(0) }],
  ])("refuses %s", async (_what, over) => {
    await assertFails(setDoc(doc(pointers(anon()), ANON_ID), sent(over)));
  });
});
