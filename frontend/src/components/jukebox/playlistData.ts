import { useEffect, useState } from "react";
import {
  collection, deleteDoc, doc, getDoc, onSnapshot, serverTimestamp, setDoc, writeBatch,
} from "firebase/firestore";
import { db } from "../../firebase";
import { ANONYMOUS_NAME } from "../../lib/identity";
import { long, many } from "../../lib/jukebox";
import { PLAYLIST_NAME_MAX, PLAYLIST_TRACKS_MAX } from "../../lib/limits";
import { fetchRatings, type MemberAccess } from "../../lib/memberAccess";
import type { AiPlaylist, Playlist, Track } from "../../types";

/** A playlist on the page: one that people saved, or one the AI made. */
export type Listed =
  | { id: string; name: string; tracks: Playlist["tracks"]; saved: Playlist; ai?: undefined }
  | { id: string; name: string; tracks: AiPlaylist["tracks"]; saved?: undefined; ai: AiPlaylist };

interface Docs<T> {
  /** Undefined until they have arrived. */
  rows: T[] | undefined;
  failed: boolean;
}

/** One of the server's collections of playlists, as it is now. */
function useDocs<T extends { name: string }>(serverId: string, kind: "playlists" | "aiPlaylists"): Docs<T> {
  const [got, setGot] = useState<Docs<T>>({ rows: undefined, failed: false });
  useEffect(
    () =>
      onSnapshot(
        collection(db, "servers", serverId, kind),
        // The document's id is the name: it is what a change or a delete goes to.
        (snap) => setGot({ rows: snap.docs.map((d) => ({ ...d.data(), name: d.id }) as T), failed: false }),
        (e) => {
          console.warn(`useDocs: ${kind} listen failed`, e);
          setGot((was) => ({ ...was, failed: true }));
        },
      ),
    [serverId, kind],
  );
  return got;
}

/** A document just written has no time yet: it is the newest there is. */
const newest = (stamp: unknown): number => {
  const at = stamp as { toMillis?: () => number } | null | undefined;
  return typeof at?.toMillis === "function" ? at.toMillis() : Number.MAX_SAFE_INTEGER;
};

/** The AI's playlists, the newest first, and then those that people saved. */
export function usePlaylists(serverId: string): { lists: Listed[]; loaded: boolean; failed: boolean } {
  const saved = useDocs<Playlist>(serverId, "playlists");
  const ai = useDocs<AiPlaylist>(serverId, "aiPlaylists");
  return {
    lists: [
      ...(ai.rows ?? [])
        .slice()
        .sort((a, b) => newest(b.createdAt) - newest(a.createdAt))
        .map((p): Listed => ({ id: `ai:${p.name}`, name: p.name, tracks: p.tracks ?? [], ai: p })),
      ...(saved.rows ?? []).map((p): Listed => ({ id: `saved:${p.name}`, name: p.name, tracks: p.tracks ?? [], saved: p })),
    ],
    loaded: !!(saved.rows && ai.rows),
    failed: saved.failed || ai.failed,
  };
}

// ── words ──────────────────────────────────────────────────────────────

/** Whose playlist it is, as this reader sees it. The bot signs its own "AI". */
export function madeBy(list: Listed, me: string): string {
  const by = (list.ai ?? list.saved).createdBy;
  const who = !by || by === ANONYMOUS_NAME ? "" : by === me ? "you" : by;
  if (list.ai) return who && who !== "AI" ? `AI, asked by ${who}` : "Made by AI";
  return `by ${who || "someone"}`;
}

/** Saved with fewer songs than were asked for, because too few fitted. */
export const isShort = (p: AiPlaylist) => !!p.shortfall && (p.tracks?.length ?? 0) < (p.requestedCount ?? 0);

/** "12 songs, 43 min"; "8 of 12 songs, 29 min" when it came out short. */
export function sizeOf(list: Listed): string {
  const seconds = list.tracks.reduce((sum, t) => sum + (t.duration || 0), 0);
  const count = list.ai && isShort(list.ai)
    ? `${list.tracks.length} of ${many(list.ai.requestedCount ?? 0, "song")}`
    : many(list.tracks.length, "song");
  return seconds ? `${count}, ${long(seconds)}` : count;
}

/** What an AI playlist was to be: the words that were heard, or where it was taken from. */
export function askedFor(p: AiPlaylist): string {
  const words = p.prompt?.trim();
  if (words) return `“${words}”`;
  if (p.source === "history_top") return "the most played songs";
  if (p.source === "history_recent") return "the songs played lately";
  if (p.topic) return p.source === "taste" ? `“${p.topic}”, based on what is played here` : `“${p.topic}”`;
  return p.source === "taste" ? "something based on what is played here" : "";
}

// ── what this reader said of the AI's playlists ────────────────────────

export interface MyRatings {
  /** 1, -1, or 0 for nothing said. */
  of: (key: string | undefined) => number;
  keep: (token: string, key: string, value: number) => void;
}

export function useMyRatings(access: MemberAccess | null): MyRatings {
  const [held, setHeld] = useState<{ token: string; mine: Record<string, number> }>({ token: "", mine: {} });
  useEffect(() => {
    if (!access) return;
    const stop = new AbortController();
    void fetchRatings(access, "", stop.signal)
      .then((answer) => {
        if (stop.signal.aborted || "problem" in answer) return;
        // What was pressed while this was on its way is newer than it.
        setHeld((was) => ({
          token: access.token,
          mine: { ...answer.playlists, ...(was.token === access.token ? was.mine : {}) },
        }));
      })
      .catch(() => {}); // The buttons work without it; they only start unpressed.
    return () => stop.abort();
  }, [access]);
  return {
    of: (key) => (key && access && held.token === access.token ? (held.mine[key] ?? 0) : 0),
    keep: (token, key, value) =>
      setHeld((was) => ({ token, mine: { ...(was.token === token ? was.mine : {}), [key]: value } })),
  };
}

// ── saving and deleting ────────────────────────────────────────────────

const at = (serverId: string, name: string) => doc(db, "servers", serverId, "playlists", name);

/** Why a playlist cannot be called this; "" when it can. */
export function nameProblem(name: string): string {
  if (name.length > PLAYLIST_NAME_MAX) return `A name can have at most ${PLAYLIST_NAME_MAX} letters.`;
  // The name is the document's id, which these would break.
  if (name.includes("/")) return "A name cannot have a slash (/) in it.";
  if (/^(\.{1,2}|__.*__)$/.test(name)) return "That name cannot be used. Try another one.";
  return "";
}

/**
 * Saves a playlist, new or changed; `was` is the name it had. Another name
 * means another document, so the old one goes in the same write. Gives back
 * why it was not saved, or "".
 */
export async function savePlaylist(
  serverId: string,
  { was, name, tracks, by }: { was?: string; name: string; tracks: (Omit<Track, "requestedBy"> & { requestedBy?: string })[]; by: string },
): Promise<string> {
  const wrong = nameProblem(name);
  if (wrong) return wrong;
  if (tracks.length > PLAYLIST_TRACKS_MAX) {
    return `A playlist can hold at most ${many(PLAYLIST_TRACKS_MAX, "song")}.`;
  }
  try {
    if (name !== was && (await getDoc(at(serverId, name))).exists()) {
      return `There is already a playlist called “${name}”. Give this one another name.`;
    }
    // Whoever made it, and when, stays with it.
    const before = was ? await getDoc(at(serverId, was)) : null;
    const old = before?.exists() ? (before.data() as Partial<Playlist>) : null;
    const batch = writeBatch(db);
    batch.set(at(serverId, name), {
      name,
      tracks: tracks.map((t) => ({
        title: t.title || "Unknown", artist: t.artist || "", url: t.url || "",
        thumbnail: t.thumbnail || "", duration: t.duration || 0, requestedBy: t.requestedBy || by,
      })),
      createdBy: old?.createdBy ?? by,
      createdAt: old?.createdAt ?? serverTimestamp(),
    });
    if (was && was !== name) batch.delete(at(serverId, was));
    await batch.commit();
    return "";
  } catch (e) {
    console.warn("savePlaylist failed", e);
    return "The playlist could not be saved. Check your connection and try again.";
  }
}

/** Deletes a playlist, and gives back how to undo it. Only the bot can write
 *  an AI playlist, so for those there is no way back. */
export async function deletePlaylist(serverId: string, list: Listed): Promise<(() => Promise<void>) | undefined> {
  if (list.ai) {
    await deleteDoc(doc(db, "servers", serverId, "aiPlaylists", list.name));
    return undefined;
  }
  const { saved } = list;
  await deleteDoc(at(serverId, list.name));
  return () => setDoc(at(serverId, list.name), saved);
}
