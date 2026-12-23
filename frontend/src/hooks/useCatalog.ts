import { useEffect, useRef, useState } from "react";
import { collection, doc, onSnapshot } from "firebase/firestore";
import { db } from "../firebase";
import { fetchCatalog, type MemberAccess, type MemberProblem } from "../lib/memberAccess";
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
  /** `undefined` until the first answer. */
  tracks: CatalogTrack[] | undefined;
  /** Songs in the catalog; more than are listed when it is very large. */
  total: number;
  /** Why the last request brought nothing; songs from before it stay. */
  problem: MemberProblem | null;
}

const REFRESH_MS = 2 * 60_000;
const NOBODY: MemberAccess = { url: "", serverId: "", token: "" };

/**
 * The catalog's songs, newest first, from the bot itself. Asked for again
 * every two minutes while the panel is open and the tab is in front, and at
 * once when `songs` (the catalog's size, which the dashboard follows live)
 * changes. An unchanged list is not downloaded twice.
 */
export function useCatalogTracks(
  access: MemberAccess | null,
  songs: number,
): CatalogTracksState {
  // Without a sign-in there is nobody to ask as: nothing is fetched.
  const { url, serverId, token } = access ?? NOBODY;
  const [state, setState] = useState<CatalogTracksState>({
    tracks: undefined, total: 0, problem: null,
  });
  const tag = useRef("");

  // Another sign-in, or none: nothing of the last one's stays.
  useEffect(
    () => () => {
      tag.current = "";
      setState({ tracks: undefined, total: 0, problem: null });
    },
    [token],
  );
  useEffect(() => {
    if (!token) return;
    const abort = new AbortController();
    const load = async () => {
      if (document.hidden && tag.current) return;
      const answer = await fetchCatalog({ url, serverId, token }, tag.current, abort.signal);
      if (abort.signal.aborted) return;
      if ("problem" in answer) {
        setState((old) => ({ ...old, problem: answer.problem }));
      } else if ("unchanged" in answer) {
        setState((old) => (old.problem ? { ...old, problem: null } : old));
      } else {
        tag.current = answer.tag;
        setState({ tracks: answer.tracks, total: answer.total, problem: null });
      }
    };
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      abort.abort();
      clearInterval(timer);
    };
  }, [url, serverId, token, songs]);

  return state;
}
