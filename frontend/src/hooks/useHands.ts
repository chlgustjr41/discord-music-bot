import { useEffect } from "react";
import {
  collection, deleteDoc, doc, limit, onSnapshot, orderBy, query, serverTimestamp, setDoc,
} from "firebase/firestore";
import { forgetGuests, hear, tellThrough } from "../components/side/live";
import { db } from "../firebase";
import { fromWire, toWire } from "../lib/hands";

/** Only the hands that moved last: nobody can follow more of them, and what
 *  was left behind by pages long closed is not read each time. */
const MOST_HANDS = 12;

/** When it was written: tells a new message from one that was seen already. */
export const timeOf = (at: unknown): number => {
  const stamp = at as { toMillis?: () => number } | null | undefined;
  return typeof stamp?.toMillis === "function" ? stamp.toMillis() : 0;
};

/**
 * Joins this page's hand on the record player with everyone else's. All the
 * rules are in lib/hands.ts and side/live.ts; this is only the connection.
 * Where it is not allowed, or not wanted (`on`), the page works as if it were alone.
 */
export function useHands(sessionCode: string, selfId: string | null, on: boolean): void {
  useEffect(() => {
    if (!on) return;
    const seen = new Map<string, number>();
    let first = true;
    const stop = onSnapshot(
      query(collection(db, "presence", sessionCode, "hands"), orderBy("at", "desc"), limit(MOST_HANDS)),
      (snap) => {
        const here = new Set<string>();
        for (const d of snap.docs) {
          here.add(d.id);
          const data = d.data();
          const at = timeOf(data.at);
          if (seen.get(d.id) === at) continue;
          seen.set(d.id, at);
          // What lies there on arrival may be from a page that was closed long
          // ago. A hand that is still at it says so again in a moment.
          if (!first) hear(d.id, fromWire(data));
        }
        for (const id of [...seen.keys()]) {
          if (here.has(id)) continue;
          seen.delete(id);
          hear(id, null);
        }
        first = false;
      },
      (e) => console.warn("useHands: listen failed", e),
    );
    return () => {
      stop();
      forgetGuests();
    };
  }, [sessionCode, on]);

  useEffect(() => {
    if (!selfId || !on) return;
    const mine = doc(db, "presence", sessionCode, "hands", selfId);
    const join = () => tellThrough((signal) =>
      signal ? setDoc(mine, { ...toWire(signal), at: serverTimestamp() }) : deleteDoc(mine));
    const leave = () => tellThrough(null);
    join();
    // The page may come back from the browser's memory as it was.
    window.addEventListener("pagehide", leave);
    window.addEventListener("pageshow", join);
    return () => {
      window.removeEventListener("pagehide", leave);
      window.removeEventListener("pageshow", join);
      leave();
    };
  }, [sessionCode, selfId, on]);
}
