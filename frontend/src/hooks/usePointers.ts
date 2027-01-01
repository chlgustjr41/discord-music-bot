import { useEffect } from "react";
import { collection, deleteDoc, doc, limit, onSnapshot, orderBy, query, serverTimestamp, setDoc } from "firebase/firestore";
import { forgetPointers, hearPointer, leaveGone, point, pointThrough, presses, stir } from "../components/side/pointers";
import { findAgain, placeOf } from "../components/side/spots";
import { db } from "../firebase";
import { GONE_MS, fromWire, toWire } from "../lib/pointers";
import { timeOf } from "./useHands";

/** Only those that moved last: more of them would be a crowd. */
const MOST = 12;
/** What is dragged from where it is: there one is as soon as it is taken. */
const GRIPS = "input[type=range], [role=slider], .player [data-spot=record]";
/** So often one looks whether what was pressed is still there. */
const LOOK_MS = 300;

/**
 * Joins this reader's place on the page with everyone else's, while `on`. The
 * rules are in side/pointers.ts; this is only the connection, and the ear for
 * what is pressed. Where it is not allowed the page works as if it were alone.
 */
export function usePointers(sessionCode: string, selfId: string | null, on: boolean): void {
  useEffect(() => {
    if (!on || !selfId) return;
    const all = collection(db, "presence", sessionCode, "pointers");
    const mine = doc(db, "presence", sessionCode, "pointers", selfId);
    const join = () => pointThrough((pointer) => setDoc(mine, { ...toWire(pointer), at: serverTimestamp() }), selfId);
    const leave = () => {
      pointThrough(null);
      deleteDoc(mine).catch(() => {});
    };
    join();

    const seen = new Map<string, number>();
    let first = true;
    const stop = onSnapshot(query(all, orderBy("at", "desc"), limit(MOST)), (snap) => {
      const here = new Set<string>();
      for (const d of snap.docs) {
        here.add(d.id);
        const data = d.data();
        const at = timeOf(data.at);
        if (seen.get(d.id) === at) continue;
        seen.set(d.id, at);
        // On arrival a hold counts only if it was said a moment ago.
        hearPointer(d.id, fromWire(data), first && Date.now() - at > GONE_MS);
      }
      for (const id of [...seen.keys()]) {
        if (here.has(id)) continue;
        seen.delete(id);
        hearPointer(id, null);
      }
      first = false;
    }, (e) => console.warn("usePointers: listen failed", e));

    // A press is heard before anything on the page can stop it. "click", since
    // the first touch of a finger may be the start of a scroll.
    const pointAt = (what: EventTarget | null) => {
      const spot = what instanceof Element ? placeOf(what) : null;
      stir();
      if (spot) point(spot, (what as Element).closest("button, a, input, [data-key]"));
    };
    const grip = (e: Event) => e.target instanceof Element && !!e.target.closest(GRIPS);
    /** How many presses there were when the button went down. */
    let before: number | null = null;
    const press = (e: MouseEvent) => {
      // A grip and a dragged song were told of when they were taken: to let go
      // is no other press. A click by key has no such moment.
      const told = !!e.detail && before !== null && before !== presses();
      before = null;
      if (!told) pointAt(e.target);
    };
    const grab = (e: PointerEvent) => {
      before = presses();
      if (!e.button && grip(e)) pointAt(e.target);
    };
    // Somebody may have turned the page, and what was pressed went with it.
    const look = setInterval(() => leaveGone((spot, el, group) => !!findAgain(spot, el, group, true)), LOOK_MS);
    window.addEventListener("click", press, true);
    window.addEventListener("pointerdown", grab, true);
    for (const what of ["pointermove", "wheel", "touchmove"]) window.addEventListener(what, stir, { passive: true, capture: true });
    window.addEventListener("keydown", stir, true);
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", join);
    return () => {
      clearInterval(look);
      window.removeEventListener("click", press, true);
      window.removeEventListener("pointerdown", grab, true);
      for (const what of ["pointermove", "wheel", "touchmove"]) window.removeEventListener(what, stir, true);
      window.removeEventListener("keydown", stir, true);
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", join);
      stop();
      forgetPointers();
      leave();
    };
  }, [sessionCode, selfId, on]);
}
