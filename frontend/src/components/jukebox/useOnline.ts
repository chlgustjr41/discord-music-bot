import { useEffect, useRef, useState } from "react";
import { doc, updateDoc } from "firebase/firestore";
import { db } from "../../firebase";
import { SEARCH_QUERY_MAX } from "../../lib/limits";
import { bumpMemberStat } from "../../lib/social";
import type { SearchResult } from "../../types";
import { useJukebox } from "./session";

export type OnlineStatus = "idle" | "searching" | "done" | "none" | "timeout" | "failed";

export interface Online {
  status: OnlineStatus;
  results: SearchResult[];
  /** The name of the playlist a pasted link led to. */
  playlistName: string | null;
}

const IDLE: Online = { status: "idle", results: [], playlistName: null };
const SEARCHING: Online = { status: "searching", results: [], playlistName: null };
/** The reader has stopped typing for this long before the bot is asked. */
const WAIT_MS = 500;
/** With no answer after this long the bot is taken to be away. */
const GIVE_UP_MS = 15_000;

/**
 * What a text search or a pasted link finds online. The dashboard cannot
 * search itself: it writes `searchQuery` on the server document, the bot
 * looks, and puts what it found in `searchResults`, clearing the query.
 */
export function useOnline(query: string): Online {
  const { serverId, state } = useJukebox();
  const q = query.trim().slice(0, SEARCH_QUERY_MAX);
  const [answer, setAnswer] = useState<Online & { q: string }>({ ...IDLE, q: "" });
  const waiting = useRef("");

  useEffect(() => {
    if (!q) {
      waiting.current = "";
      return;
    }
    const timer = setTimeout(() => {
      waiting.current = q;
      setAnswer({ ...SEARCHING, q });
      updateDoc(doc(db, "servers", serverId), { searchQuery: q, searchResults: [] })
        .then(() => bumpMemberStat(serverId, "searches"))
        .catch(() => {
          if (waiting.current !== q) return;
          waiting.current = "";
          setAnswer({ status: "failed", results: [], playlistName: null, q });
        });
    }, WAIT_MS);
    return () => clearTimeout(timer);
  }, [q, serverId]);

  const { searchQuery, searchResults, searchPlaylistName } = state;
  useEffect(() => {
    const asked = waiting.current;
    // The query still stands on the document: the bot is working on it.
    if (!asked || searchQuery) return;
    waiting.current = "";
    const results = searchResults ?? [];
    // The bot's answer arrives from outside of React; this is where it comes in.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setAnswer({
      q: asked, results, status: results.length ? "done" : "none",
      playlistName: results.length ? (searchPlaylistName ?? null) : null,
    });
  }, [searchQuery, searchResults, searchPlaylistName]);

  const searching = answer.status === "searching" ? answer.q : "";
  useEffect(() => {
    if (!searching) return;
    const timer = setTimeout(() => {
      if (waiting.current !== searching) return;
      waiting.current = "";
      setAnswer((a) => (a.q === searching ? { ...a, status: "timeout" } : a));
    }, GIVE_UP_MS);
    return () => clearTimeout(timer);
  }, [searching]);

  if (!q) return IDLE;
  // Typed, but not asked yet: it is on its way.
  return answer.q === q ? answer : SEARCHING;
}
