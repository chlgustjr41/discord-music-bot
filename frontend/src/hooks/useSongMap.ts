import { useEffect, useRef, useState } from "react";
import { collection, limit, onSnapshot, orderBy, query } from "firebase/firestore";
import { db } from "../firebase";
import { fetchSongMap, type MemberAccess, type MemberProblem, type PublishedMap } from "../lib/memberAccess";
import type { MusicHistoryEntry } from "../types";

const REFRESH_MS = 2 * 60_000;
const NOBODY: MemberAccess = { url: "", serverId: "", token: "" };

export interface SongMapState {
  /** `undefined` until the first answer; `null` when the bot has none yet. */
  map: PublishedMap | null | undefined;
  /** Why the last request brought nothing; a map from before it stays. */
  problem: MemberProblem | null;
}
const NOTHING: SongMapState = { map: undefined, problem: null };

/**
 * The map of the catalog's songs, from the bot itself, asked for the way the
 * list is (useCatalogTracks).
 */
export function useSongMap(access: MemberAccess | null): SongMapState {
  // Without a sign-in there is nobody to ask as: nothing is fetched.
  const { url, serverId, token } = access ?? NOBODY;
  const [state, setState] = useState(NOTHING);
  const tag = useRef("");

  // Another sign-in, or none: nothing of the last one's stays.
  useEffect(
    () => () => {
      tag.current = "";
      setState(NOTHING);
    },
    [token],
  );
  useEffect(() => {
    if (!token) return;
    const abort = new AbortController();
    const load = async () => {
      if (document.hidden && tag.current) return;
      const answer = await fetchSongMap({ url, serverId, token }, tag.current, abort.signal);
      if (abort.signal.aborted) return;
      if ("problem" in answer) {
        setState((old) => ({ ...old, problem: answer.problem }));
      } else if ("unchanged" in answer) {
        setState((old) => (old.problem ? { ...old, problem: null } : old));
      } else {
        tag.current = answer.tag;
        setState({ map: answer.map.places.length ? answer.map : null, problem: null });
      }
    };
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      abort.abort();
      clearInterval(timer);
    };
  }, [url, serverId, token]);

  return state;
}

/** This server's hundred most played songs, live: a play counts at once.
 *  `undefined` until they are here, so that "none" is not said too soon. */
export function useTopPlays(serverId: string): MusicHistoryEntry[] | undefined {
  const [history, setHistory] = useState<MusicHistoryEntry[] | undefined>(undefined);

  useEffect(() => {
    return onSnapshot(
      query(
        collection(db, "servers", serverId, "musicHistory"),
        orderBy("playCount", "desc"),
        limit(100),
      ),
      (snap) => setHistory(snap.docs.map((d) => ({ ...d.data(), id: d.id }) as MusicHistoryEntry)),
      (e) => {
        console.warn("useTopPlays: listen failed", e);
        setHistory((old) => old ?? []);
      },
    );
  }, [serverId]);

  return history;
}
