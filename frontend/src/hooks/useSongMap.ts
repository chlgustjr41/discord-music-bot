import { useEffect, useRef, useState } from "react";
import { collection, limit, onSnapshot, orderBy, query } from "firebase/firestore";
import { db } from "../firebase";
import { fetchSongMap, type MemberAccess, type PublishedMap } from "../lib/memberAccess";
import type { MusicHistoryEntry } from "../types";

const REFRESH_MS = 2 * 60_000;
const NOBODY: MemberAccess = { url: "", serverId: "", token: "" };

/**
 * The map of the catalog's songs, from the bot itself, asked for the way the
 * list is (useCatalogTracks). `undefined` while loading; `null` when the bot
 * has none yet or could not be asked. A map once shown stays through a
 * failed request; the list, asked for beside it, says what is wrong.
 */
export function useSongMap(access: MemberAccess | null): PublishedMap | null | undefined {
  // Without a sign-in there is nobody to ask as: nothing is fetched.
  const { url, serverId, token } = access ?? NOBODY;
  const [map, setMap] = useState<PublishedMap | null | undefined>(undefined);
  const tag = useRef("");

  // Another sign-in, or none: nothing of the last one's stays.
  useEffect(
    () => () => {
      tag.current = "";
      setMap(undefined);
    },
    [token],
  );
  useEffect(() => {
    if (!token) return;
    const abort = new AbortController();
    const load = async () => {
      if (document.hidden && tag.current) return;
      const answer = await fetchSongMap({ url, serverId, token }, tag.current, abort.signal);
      if (abort.signal.aborted || "unchanged" in answer) return;
      if ("problem" in answer) {
        setMap((old) => old ?? null);
      } else {
        tag.current = answer.tag;
        setMap(answer.map.places.length ? answer.map : null);
      }
    };
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      abort.abort();
      clearInterval(timer);
    };
  }, [url, serverId, token]);

  return map;
}

/** This server's hundred most played songs, live: a play counts at once. */
export function useTopPlays(serverId: string): MusicHistoryEntry[] {
  const [history, setHistory] = useState<MusicHistoryEntry[]>([]);

  useEffect(() => {
    return onSnapshot(
      query(
        collection(db, "servers", serverId, "musicHistory"),
        orderBy("playCount", "desc"),
        limit(100),
      ),
      (snap) => setHistory(snap.docs.map((d) => ({ ...d.data(), id: d.id }) as MusicHistoryEntry)),
      (e) => console.warn("useTopPlays: listen failed", e),
    );
  }, [serverId]);

  return history;
}
