import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  collection, doc, getDoc, increment, limit, onSnapshot, orderBy, query, serverTimestamp,
  setDoc, updateDoc,
} from "firebase/firestore";
import { db } from "../../firebase";
import { useCatalogStatus, useCatalogTracks } from "../../hooks/useCatalog";
import { useSongMap, useTopPlays } from "../../hooks/useSongMap";
import { useSuggestions, type Suggestions } from "../../hooks/useSuggestions";
import { getIdentityName, useIdentity } from "../../lib/identity";
import { cap, elapsedOf, hash, many, moved, queueKeys, reordered, shuffled, without } from "../../lib/jukebox";
import { land as landOf, tones as tonesOf, type Land } from "../../lib/mapBorders";
import { PROBLEMS, safeMembersUrl, useMemberLogin, type MemberAccess, type MemberProblem } from "../../lib/memberAccess";
import { addTracksToQueue, bumpMemberStat } from "../../lib/social";
import { joinSongs, playsOf, type LikelySong, type MapRegion, type MapSong } from "../../lib/songMap";
import type { LogEntry } from "../../hooks/useActivityToasts";
import type { CatalogStatus, CatalogTrack, CurrentTrack, MusicHistoryEntry, ServerState, Track } from "../../types";
import type { DiscSong } from "./Disc";

/** A song as the dashboard shows it, wherever it came from. */
export interface Song extends DiscSong {
  thumbnail: string;
  duration: number;
  /** Its area on the map; -1 when the map has no place for it. */
  region: number;
  /** Its place in the map's list of songs; -1 when not on it. */
  index: number;
  catalog?: CatalogTrack;
}

/** A song in a list, with why it is there. */
export interface Item {
  song: Song;
  /** The song that this one is like. */
  because?: Song;
  /** Whoever added it, a play count: shown where the artist would repeat. */
  note?: string;
  /** What stands for it where it came from (a history row's id). */
  ref?: string;
}

/** A place in the queue: before this song of it (none at its end). Should that
 *  be gone by then, the number has to do. */
export interface Slot { to: number; before: string | undefined }
export type Where = "end" | "next" | "now" | Slot;
export type Place = "songs" | "playlists" | "map" | "room";
export type RoomTab = "here" | "taste" | "happened" | "catalog";

export interface Draft {
  /** The saved playlist being edited; absent for a new one. */
  name?: string;
  title: string;
  tracks: Track[];
}

export interface GoTo {
  tab?: RoomTab;
  song?: Song;
  list?: string;
}

export interface Toast {
  key: number;
  text: string;
  undo?: () => void;
}

type Loose = { url?: string; title: string; artist?: string; thumbnail?: string; duration?: number };

export interface Jukebox {
  serverId: string;
  sessionCode: string;
  state: ServerState;
  /** The name this browser adds songs under. */
  me: string;
  /** The bot is in a voice channel. */
  connected: boolean;
  resetting: boolean;

  /** Where the bot serves what only members may see; null when it has no Discord sign-in. */
  membersUrl: string | null;
  /** Who is asking, once signed in to Discord. The songs, the map, commands and ratings need it. */
  access: MemberAccess | null;
  /** Why the songs could not be fetched, when they could not. */
  problem: MemberProblem | null;
  /** What the bot's catalog holds; null when this bot has none. */
  catalog: CatalogStatus | null | undefined;
  /** Every song of the catalog, newest first; undefined until fetched. */
  tracks: CatalogTrack[] | undefined;
  /** Songs in the catalog when `tracks` came; more than are listed when it is very large. */
  total: number;
  /** What happened on this page since it was opened. */
  log: LogEntry[];

  /** Every song: first the `placed` ones the map has a place for, then the
   *  rest, whose region is -1. Empty until they have loaded. */
  songs: MapSong[];
  placed: number;
  regions: MapRegion[];
  /** The areas' names, ready to show. */
  areas: string[];
  /** The colour (0 … 4) of an area; -1 for none. */
  toneOf: (region: number) => number;
  land: Land | null;
  /** The songs have answered (or cannot be asked for): nothing more is coming. */
  mapReady: boolean;
  /** Why the map could not be had, when only that failed. */
  mapProblem: MemberProblem | null;
  find: (track: Loose) => number;
  songOf: (track: Loose) => Song;
  songAt: (index: number) => Song;

  /** This server's most played songs, most first. */
  top: MusicHistoryEntry[];
  /** Whether `top` has come in; until then an empty one says nothing. */
  playsReady: boolean;
  /** And its latest, newest first. */
  recent: MusicHistoryEntry[];
  /** Times each song of the map was played here: its place -> times. */
  plays: Map<number, number>;
  /** Songs this server might like, the best first. */
  likely: LikelySong[];
  /** To be told which of them somebody looked at (useSeen). */
  saw: Suggestions["saw"];
  /** Asks for others, where the bot can be asked. */
  renew: Suggestions["renew"];
  /** What to say when there are none. */
  noLikely: { title: string; text: string };

  keys: string[];
  toast: Toast | null;
  say: (text: string, undo?: () => void | Promise<void>) => void;
  hideToast: () => void;

  add: (songs: Song | Song[], where?: Where, label?: string) => void;
  addTracks: (tracks: Omit<Track, "requestedBy">[], where: Where, label: string) => void;
  replace: (tracks: Omit<Track, "requestedBy">[], label: string) => void;
  remove: (keys: string[]) => void;
  move: (from: number, to: number) => void;
  shuffle: () => void;
  clear: () => void;
  playNow: (key: string) => void;
  /** One song of the queue, or several in the order they are in. */
  playNext: (keys: string | string[]) => void;
  playLast: (key: string) => void;
  toggle: () => void;
  skip: () => void;
  loop: () => void;
  seek: (seconds: number) => void;
  setVolume: (value: number) => void;
  announce: () => void;

  go: (place: Place, to?: GoTo) => void;
  edit: (draft: Draft) => void;
}

export const JukeboxContext = createContext<Jukebox | null>(null);

export function useJukebox(): Jukebox {
  const value = useContext(JukeboxContext);
  if (!value) throw new Error("useJukebox is used outside of the dashboard");
  return value;
}

/** Who asked for a song, as this reader sees it. */
export const whoOf = (name: string | undefined, me: string) =>
  !name ? "Someone" : name === me ? "You" : name;

const FAILED = "That could not be saved. Check your connection and try again.";

/** This server's latest plays, newest first. One row per song: its last play. */
function useRecentPlays(serverId: string): MusicHistoryEntry[] {
  const [rows, setRows] = useState<MusicHistoryEntry[]>([]);
  useEffect(
    () =>
      onSnapshot(
        query(collection(db, "servers", serverId, "musicHistory"), orderBy("addedAt", "desc"), limit(50)),
        (snap) => setRows(snap.docs.map((d) => ({ ...d.data(), id: d.id }) as MusicHistoryEntry)),
        (e) => console.warn("useRecentPlays: listen failed", e),
      ),
    [serverId],
  );
  return rows;
}

const nameKey = (title: string, artist: string | undefined) =>
  `${title.trim().toLowerCase()}|${(artist ?? "").trim().toLowerCase()}`;

interface Wiring {
  serverId: string;
  sessionCode: string;
  state: ServerState;
  resetting: boolean;
  log: LogEntry[];
  go: Jukebox["go"];
  edit: Jukebox["edit"];
}

/** Everything the dashboard's parts share: the data, and what can be done. */
export function useSession({ serverId, sessionCode, state, resetting, log, go, edit }: Wiring): Jukebox {
  const me = useIdentity().name;
  const membersUrl = safeMembersUrl(state.membersUrl);
  const { login } = useMemberLogin();
  const token = login?.token;
  const access = useMemo<MemberAccess | null>(
    () => (membersUrl && token ? { url: membersUrl, serverId, token } : null),
    [membersUrl, serverId, token],
  );
  const catalog = useCatalogStatus(true);
  const fetched = useCatalogTracks(access, catalog?.songs ?? 0);
  const { problem } = fetched;
  const published = useSongMap(access);
  const mapProblem = published.problem;
  // Someone who has left the server stops seeing songs from before, too.
  const shut = !access || problem === "not-a-member";
  const tracks = shut ? undefined : fetched.tracks;
  const map = shut ? undefined : published.map;
  const played = useTopPlays(serverId);
  const top = useMemo(() => played ?? [], [played]);
  const recent = useRecentPlays(serverId);
  const [toast, setToast] = useState<Toast | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const said = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);

  // Songs the map has a place for come first; the rest (new ones, or all of
  // them while there is no map) follow, in no area.
  const { songs, placed } = useMemo(() => {
    if (!tracks) return { songs: [] as MapSong[], placed: 0 };
    const on = map ? joinSongs(map.places, tracks) : [];
    const known = new Set(on.map(({ track }) => track.id));
    const rest = tracks
      .filter((track) => !known.has(track.id))
      .map((track): MapSong => ({ track, x: -1, y: -1, region: -1, closest: [] }));
    return { songs: [...on, ...rest], placed: on.length };
  }, [map, tracks]);
  const regions = useMemo(() => map?.regions ?? [], [map]);
  const land = useMemo(
    () => (placed ? landOf(songs.slice(0, placed), regions.length) : null),
    [songs, placed, regions.length],
  );
  const tones = useMemo(
    () => tonesOf(regions.length, land?.neighbours ?? []),
    [regions.length, land],
  );
  const areas = useMemo(
    () => regions.map((r, i) => cap(r.name.replace(/ · /g, " and ")) || `Area ${i + 1}`),
    [regions],
  );
  const lookup = useMemo(() => {
    const byUrl = new Map<string, number>();
    const byName = new Map<string, number>();
    songs.forEach(({ track }, i) => {
      if (track.url) byUrl.set(track.url, i);
      byName.set(nameKey(track.title, track.artist), i);
    });
    return { byUrl, byName };
  }, [songs]);
  const plays = useMemo(() => playsOf(songs, top), [songs, top]);
  const might = useSuggestions({
    access: shut ? null : access, songs, plays, recent,
    waiting: [state.currentTrack?.url, ...(state.queue ?? []).map((t) => t.url)],
  });
  const mapReady = !access || !!problem || !!mapProblem || (map !== undefined && tracks !== undefined);
  const noLikely = problem ? { title: "The songs did not come", text: PROBLEMS[problem] }
    : !mapReady || !might.ready || !played ? { title: "Looking for songs like yours", text: "This takes a moment." }
    : might.resting ? {
      title: "That was all for now",
      text: "Songs take a break once you have seen or played them. They come back later.",
    }
    : { title: "Nothing to suggest yet", text: "Play a few songs, and songs like them show up here." };
  const keys = useMemo(() => queueKeys(state.queue ?? []), [state.queue]);

  const toneOf = (region: number) => tones[region] ?? -1;
  const find = (track: Loose) =>
    (track.url ? lookup.byUrl.get(track.url) : undefined) ??
    lookup.byName.get(nameKey(track.title ?? "", track.artist)) ?? -1;
  const songAt = (index: number): Song => {
    const { track, region } = songs[index];
    return {
      title: track.title, artist: track.artist ?? "", url: track.url ?? "",
      thumbnail: track.thumbnail ?? "", duration: track.duration ?? 0,
      region, index, genre: track.genres?.[0], catalog: track,
      tone: land ? toneOf(region) : hash((track.artist || track.title).toLowerCase()) % 5,
    };
  };
  const songOf = (track: Loose): Song => {
    const index = find(track);
    const known = index >= 0 ? songs[index] : undefined;
    return {
      title: track.title || "Unknown", artist: track.artist ?? "", url: track.url ?? known?.track.url ?? "",
      thumbnail: track.thumbnail || known?.track.thumbnail || "",
      duration: track.duration || known?.track.duration || 0,
      region: known?.region ?? -1, index,
      // Without a map (nobody signed in, or none made yet) colours mean no area:
      // each artist simply keeps one, so the room is not all grey.
      tone: land ? toneOf(known?.region ?? -1) : hash((track.artist || track.title || "").toLowerCase()) % 5,
      genre: known?.track.genres?.[0], catalog: known?.track,
    };
  };

  const ref = doc(db, "servers", serverId);
  const hideToast = () => {
    clearTimeout(timer.current);
    setToast(null);
  };
  const say: Jukebox["say"] = (text, undo) => {
    clearTimeout(timer.current);
    const key = ++said.current;
    setToast({
      key, text,
      undo: undo && (() => {
        hideToast();
        Promise.resolve(undo()).catch(() => say(FAILED));
      }),
    });
    timer.current = setTimeout(() => setToast((t) => (t?.key === key ? null : t)), undo ? 8000 : 4000);
  };
  /** Runs a write; a failure is said, never thrown at the reader. */
  const attempt = (run: () => Promise<void>) => {
    run().catch((e) => {
      console.warn("jukebox: write failed", e);
      say(FAILED);
    });
  };
  const liveQueue = async (): Promise<Track[]> => {
    const snap = await getDoc(ref);
    return snap.exists() ? ((snap.data().queue as Track[] | undefined) ?? []) : [];
  };
  /** Undoes a new order, with the queue as it is by then. */
  const putBack = async (before: Track[]) =>
    updateDoc(ref, { queue: reordered(before, await liveQueue()) });
  const queue = state.queue ?? [];
  const at = (key: string) => keys.indexOf(key);
  const slotIn = (current: Track[], { to, before }: Slot) => {
    const place = before === undefined ? current.length : queueKeys(current).indexOf(before);
    return place < 0 ? Math.min(to, current.length) : place;
  };

  const addTracks: Jukebox["addTracks"] = (list, where, label) => {
    const stamped: Track[] = list
      .filter((t) => t.url)
      .map((t) => ({
        title: t.title || "Unknown", artist: t.artist || "", url: t.url,
        thumbnail: t.thumbnail || "", duration: t.duration || 0, requestedBy: getIdentityName(),
      }));
    if (!stamped.length) return;
    const urls = stamped.map((t) => t.url);
    let first = -1;
    attempt(async () => {
      if (where === "end") {
        await addTracksToQueue(serverId, stamped);
      } else {
        // Read at press time: what this goes in front of must be the queue
        // as it is now, not as it was when the page was last drawn.
        const current = await liveQueue();
        first = typeof where === "string" ? 0 : slotIn(current, where);
        await updateDoc(ref, {
          queue: [...current.slice(0, first), ...stamped, ...current.slice(first)],
          ...(where === "now" ? { currentTrack: null, isPlaying: true } : {}),
        });
        bumpMemberStat(serverId, "queueAdds", stamped.length);
      }
      const text = where === "now" ? `Playing ${label}` : first === 0 ? `${label} plays next` : `Added ${label} to the queue`;
      // A song that plays cannot be unplayed, so "now" has no Undo.
      say(text, where === "now" ? undefined : async () => {
        await updateDoc(ref, { queue: without(await liveQueue(), urls) });
      });
    });
  };

  const add: Jukebox["add"] = (given, where = "end", label) => {
    const list = (Array.isArray(given) ? given : [given]).filter((s) => s.url);
    if (!list.length) return;
    addTracks(list, where, label ?? (list.length === 1 ? list[0].title : many(list.length, "song")));
  };

  const replace: Jukebox["replace"] = (list, label) => {
    const before = queue;
    const next: Track[] = list.filter((t) => t.url).map((t) => ({
      title: t.title, artist: t.artist || "", url: t.url, thumbnail: t.thumbnail || "",
      duration: t.duration || 0, requestedBy: getIdentityName(),
    }));
    if (!next.length) return;
    attempt(async () => {
      await updateDoc(ref, { queue: next });
      // What was added since stays, after the songs that come back.
      say(`Queue replaced with ${label}`, async () => {
        await updateDoc(ref, { queue: [...before, ...without(await liveQueue(), next.map((t) => t.url))] });
      });
    });
  };

  const remove: Jukebox["remove"] = (gone) => {
    const places = gone.map(at).filter((i) => i >= 0).sort((a, b) => a - b);
    if (!places.length) return;
    const taken = places.map((i) => [i, queue[i]] as const);
    attempt(async () => {
      await updateDoc(ref, { queue: queue.filter((_, i) => !places.includes(i)) });
      say(`Removed ${taken.length === 1 ? taken[0][1].title : many(taken.length, "song")}`, async () => {
        const current = await liveQueue();
        for (const [i, track] of taken) current.splice(Math.min(i, current.length), 0, track);
        await updateDoc(ref, { queue: current });
      });
    });
  };

  const move: Jukebox["move"] = (from, to) => {
    if (from === to || from < 0 || to < 0 || from >= queue.length || to >= queue.length) return;
    const track = queue[from];
    attempt(() => updateDoc(ref, { queue: moved(queue, from, to) }));
    // The leaderboard counts how often each song is moved. Best effort.
    if (track?.url) {
      setDoc(
        doc(db, "servers", serverId, "dragStats", track.url.replace(/[^A-Za-z0-9_-]/g, "_").slice(-100)),
        {
          title: track.title, artist: track.artist || "", thumbnail: track.thumbnail || "", url: track.url,
          count: increment(1), lastDraggedAt: serverTimestamp(), lastDraggedBy: getIdentityName(),
        },
        { merge: true },
      ).catch(() => {});
      bumpMemberStat(serverId, "drags");
    }
  };

  const shuffle = () => {
    if (queue.length < 2) return;
    const before = queue;
    attempt(async () => {
      await updateDoc(ref, { queue: shuffled(queue) });
      say("Queue shuffled", () => putBack(before));
    });
  };

  const clear = () => {
    if (!queue.length) return;
    const before = queue;
    attempt(async () => {
      await updateDoc(ref, { queue: [] });
      // Whatever someone added in the meantime stays, after what comes back.
      say(`Removed all ${many(before.length, "song")}`, async () => {
        await updateDoc(ref, { queue: [...before, ...(await liveQueue())] });
      });
    });
  };

  const playNow: Jukebox["playNow"] = (key) => {
    const i = at(key);
    if (i < 0) return;
    attempt(async () => {
      // The song goes to the front, and a skip makes the bot play it.
      await updateDoc(ref, { queue: moved(queue, i, 0), currentTrack: null, isPlaying: true });
      say(`Playing ${queue[i].title}`);
    });
  };

  /** A new order of the queue, with what it was as the way back. */
  const reorder = (next: Track[], text: string) => {
    const before = queue;
    attempt(async () => {
      await updateDoc(ref, { queue: next });
      say(text, () => putBack(before));
    });
  };

  const playNext: Jukebox["playNext"] = (given) => {
    const places = [given].flat().map(at).filter((i) => i >= 0).sort((a, b) => a - b);
    // In front already, in this order.
    if (places.every((place, i) => place === i)) return;
    const picked = places.map((i) => queue[i]);
    reorder(
      [...picked, ...queue.filter((_, i) => !places.includes(i))],
      picked.length === 1 ? `${picked[0].title} plays next` : `${many(picked.length, "song")} play next`,
    );
  };

  const playLast: Jukebox["playLast"] = (key) => {
    const i = at(key);
    if (i < 0 || i === queue.length - 1) return;
    reorder(moved(queue, i, queue.length - 1), `${queue[i].title} plays last`);
  };

  const toggle = () =>
    attempt(async () => {
      if (!state.currentTrack && queue.length > 0) {
        // Nothing plays but songs wait: a pause and a resume wakes the bot.
        await updateDoc(ref, { isPaused: true });
        await updateDoc(ref, { isPaused: false });
        return;
      }
      await updateDoc(ref, { isPaused: !state.isPaused });
    });

  const skip = () => {
    const was = state.currentTrack;
    attempt(async () => {
      await updateDoc(ref, { currentTrack: null, isPlaying: true });
      if (was) say(`Skipped ${was.title}`);
    });
  };

  const loop = () => {
    const next = { off: "track", track: "queue", queue: "off" }[state.loopMode] ?? "off";
    attempt(() => updateDoc(ref, { loopMode: next }));
  };

  const seek: Jukebox["seek"] = (seconds) =>
    attempt(() => updateDoc(ref, { seekPosition: Math.max(0, Math.round(seconds)) }));

  const setVolume: Jukebox["setVolume"] = (value) =>
    attempt(() => updateDoc(ref, { volume: Math.max(0, Math.min(100, Math.round(value))) }));

  const announce = () => {
    const on = state.discordNotify === false;
    attempt(async () => {
      await updateDoc(ref, { discordNotify: on });
      say(on ? "New songs are posted in the Discord text channel" : "The bot stays quiet in the text channel");
    });
  };

  return {
    serverId, sessionCode, state, me, connected: !!state.voiceChannelId, resetting,
    membersUrl, access, problem, catalog, tracks, log,
    songs, placed, regions, areas, toneOf, land, mapReady,
    mapProblem, total: fetched.total, playsReady: played !== undefined,
    find, songOf, songAt, top, recent, plays, likely: might.songs, saw: might.saw, renew: might.renew, noLikely, keys, toast, say, hideToast,
    add, addTracks, replace, remove, move, shuffle, clear, playNow, playNext, playLast,
    toggle, skip, loop, seek, setVolume, announce, go, edit,
  };
}

/**
 * Seconds of the playing song gone by. Counted from when the bot says the
 * song began, then ticked here: the bot does not write every second.
 */
export function useElapsed(track: CurrentTrack | null, paused: boolean): number {
  const sign = track ? `${track.url}\u0000${track.startedAt}` : "";
  const length = track?.duration ?? 0;
  const [seen, setSeen] = useState({ sign: "", gone: 0 });
  // A new song, or the same one moved to another moment (a seek).
  if (seen.sign !== sign) {
    // The clock is read once per song, when its start is first seen.
    // eslint-disable-next-line react-hooks/purity
    setSeen({ sign, gone: track ? elapsedOf(track.startedAt, length, Date.now()) : 0 });
  }
  useEffect(() => {
    if (!sign || paused) return;
    const tick = setInterval(
      () => setSeen((s) => ({ ...s, gone: length > 0 ? Math.min(s.gone + 1, length) : s.gone + 1 })),
      1000,
    );
    return () => clearInterval(tick);
  }, [sign, paused, length]);
  return seen.gone;
}

/** A clock that moves once a minute: for "12 min ago" and for start times. */
export function useNow(everyMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(tick);
  }, [everyMs]);
  return now;
}

/** How far the playing song has come, as a share: for the phone's thin thread. */
export function useProgress(): number {
  const { state, connected, resetting } = useJukebox();
  const track = state.currentTrack;
  const gone = useElapsed(track, state.isPaused || !connected || resetting);
  return track && track.duration > 0 ? Math.min(1, gone / track.duration) : 0;
}

export { millisOf } from "../../lib/jukebox";
