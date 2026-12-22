import { useEffect, useRef, useState } from "react";
import { collection, doc, getDoc, limit, onSnapshot, orderBy, query } from "firebase/firestore";
import { db } from "../firebase";
import { parsePages } from "../lib/catalogTracks";
import { parsePlaces, parseRegions, type MapRegion, type SongPlace } from "../lib/songMap";
import type { MusicHistoryEntry } from "../types";

export interface PublishedMap {
  regions: MapRegion[];
  places: SongPlace[];
}

/**
 * The map of the catalog's songs (catalogTracks/map and its pages), read the
 * way the list is: listen to the index, fetch the pages that changed.
 * `undefined` while loading; `null` when the bot publishes none, or it could
 * not be read whole — half a map would put songs in the wrong company.
 */
export function useSongMap(enabled: boolean): PublishedMap | null | undefined {
  const [map, setMap] = useState<PublishedMap | null | undefined>(undefined);
  const cache = useRef(new Map<string, { hash: string; places: SongPlace[] }>());

  useEffect(() => {
    if (!enabled) return;
    let latest = 0;
    const unsubscribe = onSnapshot(
      doc(db, "catalogTracks", "map"),
      async (snap) => {
        const turn = ++latest;
        const index = snap.exists() ? snap.data() : null;
        const pages = parsePages(index?.pages);
        try {
          await Promise.all(
            pages.map(async ({ id, hash }) => {
              if (cache.current.get(id)?.hash === hash) return;
              const page = await getDoc(doc(db, "catalogTracks", id));
              cache.current.set(id, { hash, places: parsePlaces(page.data()?.places) });
            }),
          );
        } catch (e) {
          console.warn("useSongMap: page not read", e);
          if (turn === latest) setMap(null);
          return;
        }
        if (turn !== latest) return;
        const places = pages.flatMap(({ id }) => cache.current.get(id)?.places ?? []);
        setMap(places.length ? { regions: parseRegions(index?.regions), places } : null);
      },
      (e) => {
        console.warn("useSongMap: listen failed", e);
        setMap(null);
      },
    );
    return () => {
      latest = -1;
      unsubscribe();
    };
  }, [enabled]);

  return map;
}

/** This server's hundred most played songs, live: a play counts at once. */
export function useTopPlays(serverId: string, enabled: boolean): MusicHistoryEntry[] {
  const [history, setHistory] = useState<MusicHistoryEntry[]>([]);

  useEffect(() => {
    if (!enabled) return;
    return onSnapshot(
      query(
        collection(db, "servers", serverId, "musicHistory"),
        orderBy("playCount", "desc"),
        limit(100),
      ),
      (snap) => setHistory(snap.docs.map((d) => ({ ...d.data(), id: d.id }) as MusicHistoryEntry)),
      (e) => console.warn("useTopPlays: listen failed", e),
    );
  }, [serverId, enabled]);

  return history;
}
