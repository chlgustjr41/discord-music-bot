import { useEffect, useMemo, useRef, useState } from "react";
import {
  fetchSuggestions, renewSuggestions, sawSuggestions, type MemberAccess, type SuggestedList,
} from "../lib/memberAccess";
import { millisOf } from "../lib/jukebox";
import { placeSuggested, playsOf, predictSongs, type LikelySong, type MapSong } from "../lib/songMap";
import type { MusicHistoryEntry } from "../types";

const REFRESH_MS = 5 * 60_000;
const CHECK_MS = 60_000;
/** With fewer left than this the bot has more (FEW in catalog/suggest.py). */
const FEW = 6;
/** How long a song has to be on screen: passing by is not looking. */
const LOOK_MS = 2_000;
/** And how much of it. */
const HALF = 0.5;
const NOBODY: MemberAccess = { url: "", serverId: "", token: "" };

export interface Suggestions {
  songs: LikelySong[];
  /** The bot has answered, or cannot be asked: nothing more is coming. */
  ready: boolean;
  /** There were songs, and all of them were taken or are resting. */
  resting: boolean;
  /** Somebody looked at these of them (places in the list of all songs):
   *  they rest from now on, for everybody on the server. */
  saw: (at: number[]) => void;
  /** Asks for other songs, for everybody on the server: whether there were
   *  any. Absent when this bot cannot be asked. */
  renew?: () => Promise<"new" | "none" | "failed">;
}

interface Asked {
  access: MemberAccess | null;
  /** Every song that is known, and how often each was played here. */
  songs: MapSong[];
  plays: Map<number, number>;
  /** Plays with their time, as many as there are at hand. */
  recent: MusicHistoryEntry[];
  /** The links of what plays now and what waits. */
  waiting?: (string | undefined)[];
}

/**
 * Songs this server might like. The bot keeps the list (state/suggestions.py):
 * one for everybody, in which a song that was seen, played or skipped rests
 * for a while. A bot from before that has none; then the songs closest to what
 * is played are worked out here, and nothing rests.
 */
export function useSuggestions({ access, songs, plays, recent, waiting = [] }: Asked): Suggestions {
  const { url, serverId, token } = access ?? NOBODY;
  /** `undefined` until the first answer; `null` when this bot has no list. */
  const [list, setList] = useState<SuggestedList | null | undefined>(undefined);
  const load = useRef<() => void>(() => {});
  /** Only the answer to the latest question counts. */
  const turn = useRef(0);
  /** What the bot was told already: "list song". */
  const told = useRef(new Set<string>());

  // Another sign-in, or none: nothing of the last one's stays.
  useEffect(() => () => setList(undefined), [url, serverId, token]);
  useEffect(() => {
    if (!token) return;
    const abort = new AbortController();
    const turns = turn;
    let asked = 0;
    load.current = async () => {
      const mine = ++turn.current;
      asked = Date.now();
      const answer = await fetchSuggestions({ url, serverId, token }, abort.signal);
      if (abort.signal.aborted || mine !== turn.current) return;
      if ("problem" in answer) setList((old) => old ?? null);
      // The same list stays the same object, so that nothing moves on screen.
      else setList((old) => (JSON.stringify(old) === JSON.stringify(answer.list) ? old : answer.list));
    };
    const ifDue = () => {
      if (!document.hidden && Date.now() - asked >= REFRESH_MS) load.current();
    };
    load.current();
    const timer = setInterval(ifDue, CHECK_MS);
    document.addEventListener("visibilitychange", ifDue);
    return () => {
      abort.abort();
      turns.current++;
      load.current = () => {};
      clearInterval(timer);
      document.removeEventListener("visibilitychange", ifDue);
    };
  }, [url, serverId, token]);

  const found = useMemo(() => {
    if (list === undefined) return [];
    if (list === null) return predictSongs(songs, plays, playsOf(songs, recent));
    const since = recent.filter((row) => millisOf(row.addedAt) >= list.made * 1000);
    return placeSuggested(songs, list.songs, playsOf(songs, since));
  }, [list, songs, plays, recent]);

  // Most of the list was taken: ask for more. Once for each song that goes,
  // and not for a list that was that short from the start.
  const left = found.filter(({ index }) => !waiting.includes(songs[index].track.url)).length;
  const missing = list && songs.length && left < Math.min(FEW, list.songs.length) ? left : -1;
  useEffect(() => {
    if (missing >= 0) load.current();
  }, [missing]);

  const saw = (at: number[]) => {
    if (!list || !token) return;
    const { made } = list;
    const news = at.map((index) => songs[index].track.id).filter((id) => !told.current.has(`${made} ${id}`));
    if (!news.length) return;
    news.forEach((id) => told.current.add(`${made} ${id}`));
    void sawSuggestions({ url, serverId, token }, made, news).then((done) => {
      if (!done) news.forEach((id) => told.current.delete(`${made} ${id}`));
    });
  };
  const renew = async () => {
    const signedIn = load.current;
    const answer = await renewSuggestions({ url, serverId, token }, list?.made ?? 0);
    if ("problem" in answer) return "failed";
    if (signedIn === load.current) {
      // Whatever else is still on its way may have been read before this list.
      turn.current++;
      // Or it came first, with a list that somebody asked for after this one.
      setList((old) => (old && old.made > answer.list.made ? old : answer.list));
    }
    return answer.list.made === list?.made ? "none" : "new";
  };
  return {
    songs: found,
    ready: !token || list !== undefined,
    // The bot has something to go by, and yet no song.
    resting: !!list && plays.size > 0 && !found.length,
    saw,
    renew: token && list?.renews ? renew : undefined,
  };
}

/**
 * Tells `saw` which songs (`at`) were looked at: those whose row was on screen
 * for a moment, and not the ones further down that one never scrolled to. The
 * element that gets the returned `ref` holds a list item (or a `data-i`) for
 * each of them, in the same order.
 */
export function useSeen(at: number[], saw: Suggestions["saw"]): (el: Element | null) => void {
  const [box, setBox] = useState<Element | null>(null);
  const latest = useRef({ at, saw });
  useEffect(() => {
    latest.current = { at, saw };
  });
  const shown = at.join(" ");
  useEffect(() => {
    if (!box || !shown) return;
    const rows = [...box.querySelectorAll("li, [data-i]")];
    /** The rows on screen, and since when somebody could look at them. */
    const since = new Map<Element, number>();
    const sees = "IntersectionObserver" in window;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      clearTimeout(timer);
      if (document.hidden || !since.size) return;
      const now = Date.now();
      const done = rows.flatMap((row, i) => ((since.get(row) ?? Infinity) <= now - LOOK_MS ? [i] : []));
      done.forEach((i) => since.delete(rows[i]));
      const { at: all, saw: tell } = latest.current;
      if (done.length) tell(done.map((i) => all[i]).filter((index) => index !== undefined));
      if (since.size) timer = setTimeout(look, Math.min(...since.values()) + LOOK_MS - now);
    };
    const onScreen = new Set<Element>(sees ? [] : rows);
    // Behind another tab nobody looks at anything: the time begins anew.
    const again = () => {
      since.clear();
      onScreen.forEach((row) => since.set(row, Date.now()));
      look();
    };
    const watcher = sees ? new IntersectionObserver((entries) => {
      for (const { target, intersectionRatio } of entries) {
        if (intersectionRatio < HALF) {
          onScreen.delete(target);
          since.delete(target);
        } else if (!onScreen.has(target)) {
          onScreen.add(target);
          since.set(target, Date.now());
        }
      }
      look();
    }, { threshold: HALF }) : null;
    rows.forEach((row) => watcher?.observe(row));
    document.addEventListener("visibilitychange", again);
    again();
    return () => {
      clearTimeout(timer);
      watcher?.disconnect();
      document.removeEventListener("visibilitychange", again);
    };
  }, [box, shown]);
  return setBox;
}
