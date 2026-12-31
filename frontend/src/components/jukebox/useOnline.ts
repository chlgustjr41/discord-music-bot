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
/** Somebody else typed the words, and asks. Should no answer come, this page does. */
const THEIRS_MS = 3500;
/** With no answer after this long the bot is taken to be away. */
const GIVE_UP_MS = 15_000;

/**
 * What a text search or a pasted link finds online. The dashboard cannot
 * search itself: it writes `searchQuery` on the server document, the bot
 * looks, and puts what it found in `searchResults`, clearing the query.
 *
 * The document has room for one search at a time, and shows whose words it is
 * at. So the answer is for those, whoever asked: with `mine` false this page
 * only listens. Words that somebody else's search pushed out are asked again.
 */
export function useOnline(query: string, mine = true): Online {
  const { serverId, state } = useJukebox();
  const q = query.trim().slice(0, SEARCH_QUERY_MAX);
  const [answer, setAnswer] = useState<Online & { q: string }>({ ...IDLE, q: "" });
  const waiting = useRef("");
  /** What the bot was last seen to be asked for. */
  const last = useRef("");
  const [again, setAgain] = useState(0);
  const have = answer.q === q && answer.status !== "searching";

  useEffect(() => {
    if (!q) {
      waiting.current = "";
      return;
    }
    if (have) return;
    const timer = setTimeout(() => {
      waiting.current = q;
      setAnswer({ ...SEARCHING, q });
      updateDoc(doc(db, "servers", serverId), { searchQuery: q, searchResults: [] })
        .then(() => bumpMemberStat(serverId, "searches"))
        .catch(() => {
          // The database took it back, and shows the answer to something older again.
          if (last.current === q) last.current = "";
          if (waiting.current === q) waiting.current = "";
          setAnswer((a) => (a.q === q ? { status: "failed", results: [], playlistName: null, q } : a));
        });
    }, mine ? WAIT_MS : THEIRS_MS);
    return () => clearTimeout(timer);
  }, [q, serverId, mine, have, again]);

  const { searchQuery, searchResults, searchPlaylistName } = state;
  useEffect(() => {
    // The query still stands on the document: the bot is working on it.
    if (searchQuery) {
      last.current = searchQuery;
      return;
    }
    const asked = last.current || waiting.current;
    if (!asked) return;
    if (asked !== q) {
      // Not again what this page has already: two readers would push out each other for ever.
      if (!waiting.current) return;
      waiting.current = "";
      setTimeout(() => setAgain((n) => n + 1));
      return;
    }
    waiting.current = "";
    const results = searchResults ?? [];
    // The bot's answer arrives from outside of React; this is where it comes in.
    setAnswer({
      q: asked, results, status: results.length ? "done" : "none",
      playlistName: results.length ? (searchPlaylistName ?? null) : null,
    });
  }, [q, searchQuery, searchResults, searchPlaylistName]);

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
