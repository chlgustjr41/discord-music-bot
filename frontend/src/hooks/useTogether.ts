import { useEffect, useRef } from "react";
import { collection, doc, onSnapshot, serverTimestamp, setDoc } from "firebase/firestore";
import { tab } from "../components/side/live";
import { boxes, deck, search } from "../components/side/together";
import { db } from "../firebase";
import {
  BOXES, boxFromWire, boxToWire, deckFromWire, deckToWire, isBox, wordsFromWire, wordsToWire,
} from "../lib/together";
import { timeOf } from "./useHands";

/** What was left like this longer ago may be from another day … */
const STALE_MS = 5 * 60_000;
/** … unless somebody turns out to be here, for which this long is given. */
const LOOK_MS = 8000;

type Data = Record<string, unknown>;
/** The store behind a document; undefined for one that is not known. */
const storeOf = (what: string) => (what === "search" ? search : what === "player" ? deck : isBox(what) ? boxes[what] : undefined);
function hear(what: string, data: Data, selfId: string, live: boolean): void {
  const by = typeof data.by === "string" ? data.by : "";
  if (what === "search") {
    const words = wordsFromWire(data);
    // The page was loaded again: these are the reader's own words.
    if (words) search.hear(words, !live && by === selfId ? "" : by, live);
  } else if (what === "player") {
    const shape = deckFromWire(data, deck.now().value.folded);
    if (shape) deck.hear(shape, by, live);
  } else if (isBox(what)) {
    const value = boxFromWire(data);
    if (value !== null) boxes[what].hear(value, by, live);
  }
}

/**
 * Joins this page's view with everyone else's while `on`: the tab, the search,
 * the player, and what is typed and chosen. The rules are in side/together.ts;
 * this is only the connection. Where it is not allowed the page works as if it
 * were alone. `company`: somebody else is on the page.
 */
export function useTogether(sessionCode: string, selfId: string | null, on: boolean, company: boolean): void {
  /** What was found on arrival, and is older. */
  const left = useRef<Map<string, Data> | null>(null);
  const others = useRef(company);
  useEffect(() => {
    if (!on || !selfId) return;
    const at = (what: string) => doc(db, "presence", sessionCode, "shared", what);
    const mark = () => ({ by: selfId, tab, at: serverTimestamp() });
    search.plug((words) => setDoc(at("search"), { ...wordsToWire(words), ...mark() }));
    deck.plug((shape) => setDoc(at("player"), { ...deckToWire(shape), ...mark() }));
    for (const box of BOXES) boxes[box].plug((value) => setDoc(at(box), { ...boxToWire(value), ...mark() }));

    const seen = new Map<string, number>();
    let first = true;
    left.current = new Map();
    const stop = onSnapshot(collection(db, "presence", sessionCode, "shared"), (snap) => {
      for (const d of snap.docs) {
        const data = d.data();
        const when = timeOf(data.at);
        if (seen.get(d.id) === when) continue;
        seen.set(d.id, when);
        left.current?.delete(d.id);
        // On coming back it is news, too: one may have gone elsewhere alone.
        if (data.tab === tab && !first) {
          storeOf(d.id)?.echo();
          continue;
        }
        if (first && !others.current && Math.abs(Date.now() - when) > STALE_MS) left.current?.set(d.id, data);
        else hear(d.id, data, selfId, !first);
      }
      first = false;
    }, (e) => console.warn("useTogether: listen failed", e));
    // Nobody is here: what was left counts no more, for whoever comes later either.
    const alone = setTimeout(() => {
      for (const what of left.current?.keys() ?? []) storeOf(what)?.renew();
      left.current = null;
    }, LOOK_MS);
    return () => {
      clearTimeout(alone);
      left.current = null;
      stop();
      for (const store of [search, deck, ...Object.values(boxes)]) store.plug(null);
    };
  }, [sessionCode, selfId, on]);

  // Somebody is here: then it is how they have it, however long they have not touched it.
  useEffect(() => {
    others.current = company;
    if (!company || !selfId || !left.current) return;
    for (const [what, data] of left.current) hear(what, data, selfId, false);
    left.current = null;
  }, [company, selfId]);
}
