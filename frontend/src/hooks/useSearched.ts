import { useEffect, useState } from "react";
import { collection, deleteDoc, doc, getDocs, limit, onSnapshot, orderBy, query, serverTimestamp, setDoc } from "firebase/firestore";
import { db } from "../firebase";
import { hash } from "../lib/jukebox";
import { searchedFromWire, searchedToWire, type Searched } from "../lib/together";
import { timeOf } from "./useHands";

const MOST = 12;
/** "night" and then "night drive" is one search, when they are this close. */
const SAME_MS = 60_000;

const at = (sessionCode: string, id: string) => doc(db, "presence", sessionCode, "searches", id);
let last = { sessionCode: "", id: "", words: "", when: 0 };

/** Keeps what somebody looked for, with what was found, for everybody on this session. */
export async function noteSearch(sessionCode: string, by: string, found: Pick<Searched, "words" | "name" | "songs">): Promise<void> {
  const data = searchedToWire(found);
  if (!(data.songs as unknown[]).length) return;
  const words = found.words.trim().toLowerCase();
  const id = hash(words).toString(36);
  const was = last;
  last = { sessionCode, id, words, when: Date.now() };
  try {
    await setDoc(at(sessionCode, id), { ...data, by, at: serverTimestamp() });
    const grew = was.sessionCode === sessionCode && was.id !== id && was.when > Date.now() - SAME_MS && words.startsWith(was.words);
    if (grew) await deleteDoc(at(sessionCode, was.id));
    // Only the latest are ever shown: the ones behind them go.
    const all = await getDocs(query(collection(db, "presence", sessionCode, "searches"), orderBy("at", "desc"), limit(MOST + 8)));
    await Promise.all(all.docs.slice(MOST).map((d) => deleteDoc(d.ref)));
  } catch (e) {
    console.warn("useSearched: a search was not kept", e);
  }
}

/** The latest searches of this session, newest first; undefined until they have come. */
export function useSearched(sessionCode: string): Searched[] | undefined {
  const [found, setFound] = useState<{ of: string; list: Searched[] }>();
  useEffect(() => onSnapshot(
    query(collection(db, "presence", sessionCode, "searches"), orderBy("at", "desc"), limit(MOST)),
    (snap) => setFound({
      of: sessionCode,
      // Its time is not known yet for one that this page is just writing.
      list: snap.docs.flatMap((d) => searchedFromWire(d.id, d.data(), timeOf(d.data().at) || Date.now()) ?? []),
    }),
    (e) => {
      console.warn("useSearched: listen failed", e);
      setFound({ of: sessionCode, list: [] });
    },
  ), [sessionCode]);
  return found?.of === sessionCode ? found.list : undefined;
}
