import {
  ArrowUpToLine, ExternalLink, FolderPlus, ListMusic, Map as MapIcon, Play, Plus, SkipForward,
} from "lucide-react";
import { safeTrackUrl } from "../../lib/catalogTracks";
import { many } from "../../lib/jukebox";
import type { Track } from "../../types";
import { savePlaylist, type Listed } from "../jukebox/playlistData";
import type { Jukebox, Song } from "../jukebox/session";
import type { Side } from "./context";
import type { Choice, Line, Menu } from "./menus";

export const trackOf = (song: Song, by: string): Track => ({
  title: song.title, artist: song.artist, url: song.url, thumbnail: song.thumbnail, duration: song.duration, requestedBy: by,
});

const named = (songs: Song[]) => (songs.length === 1 ? songs[0].title : many(songs.length, "song"));

/** Puts songs at the end of a saved playlist. Its Undo takes out only these. */
export async function addToPlaylist(side: Pick<Side, "live" | "liveLists">, id: string, songs: Song[]): Promise<void> {
  const list = (): Listed | undefined => side.liveLists().find((l) => l.id === id);
  const { serverId, me, say } = side.live();
  const into = list();
  if (!into) return say("That playlist is gone");
  const inside = new Set(into.tracks.map((t) => t.url));
  const more = songs.filter((s) => s.url && !inside.has(s.url));
  if (!more.length) return say(`${named(songs)} ${songs.length === 1 ? "is" : "are"} already in ${into.name}`);
  const save = (tracks: Listed["tracks"]) => savePlaylist(serverId, { was: into.name, name: into.name, tracks, by: me });
  const wrong = await save([...into.tracks, ...more.map((s) => trackOf(s, me))]);
  const urls = new Set(more.map((s) => s.url));
  say(wrong || `Added ${named(more)} to ${into.name}`, wrong ? undefined : async () => {
    const now = list();
    const failed = now ? await save(now.tracks.filter((t) => !urls.has(t.url))) : "That playlist is gone";
    if (failed) side.live().say(failed);
  });
}

/** The saved playlists, to add songs to. */
export function playlistChoice(side: Side, songs: Song[]): Choice {
  return {
    icon: FolderPlus,
    text: "Add to a playlist",
    off: !songs.some((s) => s.url),
    items: [
      ...side.lists.filter((l) => l.saved).map((l): Choice => ({
        icon: ListMusic, text: l.name, note: l.tracks.length, run: () => void addToPlaylist(side, l.id, songs),
      })),
      "-",
      {
        icon: Plus, text: "New playlist",
        run: () => {
          const jb = side.live();
          jb.edit({ title: "", tracks: songs.filter((s) => s.url).map((s) => trackOf(s, jb.me)) });
        },
      },
    ],
  };
}

/** What one can do with any song, wherever it is. */
export function aboutSong(side: Side, song: Song): Line[] {
  const link = safeTrackUrl(song.url);
  return [
    playlistChoice(side, [song]),
    song.region >= 0 && { icon: MapIcon, text: "Show on the song map", run: () => side.go("map", { song }) },
    !!link && {
      icon: ExternalLink,
      text: /(^|\.)(youtube\.com|youtu\.be)$/.test(new URL(link).hostname) ? "Open on YouTube" : "Open its web page",
      run: () => void window.open(link, "_blank", "noopener,noreferrer"),
    },
  ];
}

/** The menu of a song in any list but the queue. */
export function songMenu(side: Side, jb: Jukebox, song: Song, more: Line[] = []): Menu {
  const none = !song.url;
  const playing = !none && side.now?.song.url === song.url;
  return {
    label: `Choices for ${song.title}`,
    head: { song, title: song.title, note: song.artist },
    items: [
      { icon: Play, text: "Play now", off: none || playing || !jb.connected || jb.resetting, run: () => side.playSong(song) },
      { icon: ArrowUpToLine, text: "Play next", off: none, run: () => side.live().add(song, "next") },
      { icon: Plus, text: "Add to the end of the queue", off: none, run: () => side.live().add(song) },
      "-", ...aboutSong(side, song), ...(more.length ? ["-" as const, ...more] : []),
    ],
  };
}

export function nowMenu(side: Side, jb: Jukebox): Menu | null {
  const { now } = side;
  return now && {
    label: `Choices for ${now.song.title}`,
    head: { song: now.song, title: now.song.title, note: now.waiting ? "Starting now" : "Playing now" },
    items: [...aboutSong(side, now.song), "-", { icon: SkipForward, text: "Next song", off: !jb.connected || jb.resetting, run: side.next }],
  };
}
