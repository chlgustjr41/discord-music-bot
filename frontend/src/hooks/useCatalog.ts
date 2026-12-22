import { useEffect, useRef, useState } from "react";
import { collection, doc, getDoc, onSnapshot } from "firebase/firestore";
import { db } from "../firebase";
import { parsePage, parsePages } from "../lib/catalogTracks";
import type {
  CatalogJob,
  CatalogJobName,
  CatalogStatus,
  CatalogTrack,
  GrowKeyword,
} from "../types";

/**
 * catalogStatus/global — what the bot's song catalog holds and how its web
 * searches are rationed. `undefined` while loading; `null` when the bot has
 * never written it (no catalog on this bot).
 */
export function useCatalogStatus(enabled: boolean): CatalogStatus | null | undefined {
  const [status, setStatus] = useState<CatalogStatus | null | undefined>(undefined);

  useEffect(() => {
    if (!enabled) return;
    return onSnapshot(
      doc(db, "catalogStatus", "global"),
      (snap) => setStatus(snap.exists() ? (snap.data() as CatalogStatus) : null),
      (e) => {
        console.warn("useCatalogStatus: listen failed", e);
        setStatus(null);
      },
    );
  }, [enabled]);

  return status;
}

function seconds(value: unknown): number {
  // `addedAt` is a server timestamp: null in the instant between this
  // browser's write and the server's answer. Such a row is the newest.
  const at = value as { toMillis?: () => number } | null | undefined;
  return typeof at?.toMillis === "function" ? at.toMillis() / 1000 : Number.MAX_SAFE_INTEGER;
}

/** This server's keywords, oldest first. */
export function useGrowKeywords(serverId: string, enabled: boolean): GrowKeyword[] {
  const [keywords, setKeywords] = useState<GrowKeyword[]>([]);

  useEffect(() => {
    if (!enabled) return;
    return onSnapshot(
      collection(db, "servers", serverId, "growKeywords"),
      (snap) => {
        const rows = snap.docs.map((d) => {
          const data = d.data({ serverTimestamps: "estimate" });
          return { row: { ...data, id: d.id } as GrowKeyword, at: seconds(data.addedAt) };
        });
        rows.sort((a, b) => a.at - b.at || a.row.id.localeCompare(b.row.id));
        // Anyone can write these documents: show only rows that are text.
        setKeywords(rows.map((r) => r.row).filter((k) => typeof k.keyword === "string"));
      },
      (e) => console.warn("useGrowKeywords: listen failed", e),
    );
  }, [serverId, enabled]);

  return keywords;
}

/**
 * catalogStatus/jobs — which of the catalog's jobs this bot has, and how the
 * last requested run of each went. `null` when the bot has not written it.
 */
export function useCatalogJobs(enabled: boolean): Partial<Record<CatalogJobName, CatalogJob>> | null {
  const [jobs, setJobs] = useState<Partial<Record<CatalogJobName, CatalogJob>> | null>(null);

  useEffect(() => {
    if (!enabled) return;
    return onSnapshot(
      doc(db, "catalogStatus", "jobs"),
      (snap) => setJobs(snap.exists() ? (snap.data().jobs ?? null) : null),
      (e) => {
        console.warn("useCatalogJobs: listen failed", e);
        setJobs(null);
      },
    );
  }, [enabled]);

  return jobs;
}

export interface CatalogTracksState {
  /** `undefined` while loading; `null` when the bot publishes no list. */
  tracks: CatalogTrack[] | null | undefined;
  /** Songs in the catalog; more than are listed when it is very large. */
  total: number;
  /** Some pages could not be read: what is shown is not everything. */
  incomplete: boolean;
}

/**
 * The catalog's songs, newest first. The bot publishes them in pages with an
 * index naming each page's hash; this listens to the index alone and fetches
 * only the pages that changed, because every page read is billed.
 */
export function useCatalogTracks(enabled: boolean): CatalogTracksState {
  const [state, setState] = useState<CatalogTracksState>({
    tracks: undefined, total: 0, incomplete: false,
  });
  const cache = useRef(new Map<string, { hash: string; tracks: CatalogTrack[] }>());

  useEffect(() => {
    if (!enabled) return;
    let latest = 0;
    const unsubscribe = onSnapshot(
      doc(db, "catalogTracks", "index"),
      async (snap) => {
        const turn = ++latest;
        if (!snap.exists()) {
          setState({ tracks: null, total: 0, incomplete: false });
          return;
        }
        const index = snap.data();
        const pages = parsePages(index.pages);
        let incomplete = false;
        await Promise.all(
          pages.map(async ({ id, hash }) => {
            if (cache.current.get(id)?.hash === hash) return;
            try {
              const page = await getDoc(doc(db, "catalogTracks", id));
              cache.current.set(id, { hash, tracks: parsePage(page.data()?.tracks) });
            } catch (e) {
              console.warn("useCatalogTracks: page not read", e);
              incomplete = true;
            }
          }),
        );
        // A newer index arrived, or the panel closed, while pages loaded.
        if (turn !== latest) return;
        const tracks = pages.flatMap(({ id }) => cache.current.get(id)?.tracks ?? []);
        tracks.sort((a, b) => b.addedAt - a.addedAt || b.id - a.id);
        const total = typeof index.total === "number" ? index.total : tracks.length;
        setState({ tracks, total, incomplete });
      },
      (e) => {
        console.warn("useCatalogTracks: listen failed", e);
        setState({ tracks: null, total: 0, incomplete: false });
      },
    );
    return () => {
      latest = -1;
      unsubscribe();
    };
  }, [enabled]);

  return state;
}
