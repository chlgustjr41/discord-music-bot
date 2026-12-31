import { useEffect } from "react";
import { collection, doc, onSnapshot, serverTimestamp, setDoc } from "firebase/firestore";
import { tab } from "../components/side/live";
import { deck, search } from "../components/side/together";
import { db } from "../firebase";
import { deckFromWire, deckToWire, wordsFromWire, wordsToWire } from "../lib/together";
import { timeOf } from "./useHands";

/** What was left like this longer ago is not taken over by whoever arrives. */
const STALE_MS = 5 * 60_000;

/**
 * Joins this page's search and player with everyone else's while `on`. The
 * rules are in side/together.ts; this is only the connection. Where it is not
 * allowed the page works as if it were alone.
 */
export function useTogether(sessionCode: string, selfId: string | null, on: boolean): void {
  useEffect(() => {
    if (!on || !selfId) return;
    const shared = collection(db, "presence", sessionCode, "shared");
    const mark = () => ({ by: selfId, tab, at: serverTimestamp() });
    search.plug((words) => setDoc(doc(db, "presence", sessionCode, "shared", "search"), { ...wordsToWire(words), ...mark() }));
    deck.plug((shape) => setDoc(doc(db, "presence", sessionCode, "shared", "player"), { ...deckToWire(shape), ...mark() }));

    const seen = new Map<string, number>();
    let first = true;
    const stop = onSnapshot(shared, (snap) => {
      for (const d of snap.docs) {
        const data = d.data();
        const at = timeOf(data.at);
        if (seen.get(d.id) === at) continue;
        seen.set(d.id, at);
        const of = d.id === "search" ? search : d.id === "player" ? deck : null;
        if (!of) continue;
        if (data.tab === tab) {
          of.echo();
          continue;
        }
        if (first && Math.abs(Date.now() - at) > STALE_MS) continue;
        // The page was loaded again: these are the reader's own words.
        const by = typeof data.by !== "string" || (first && data.by === selfId) ? "" : data.by;
        const words = d.id === "search" ? wordsFromWire(data) : null;
        const shape = d.id === "player" ? deckFromWire(data) : null;
        if (words) search.hear(words, by, !first);
        if (shape) deck.hear(shape, by, !first);
      }
      first = false;
    }, (e) => console.warn("useTogether: listen failed", e));
    return () => {
      stop();
      search.plug(null);
      deck.plug(null);
    };
  }, [sessionCode, selfId, on]);
}
