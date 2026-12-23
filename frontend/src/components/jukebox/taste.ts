import { useMemo } from "react";
import { cap } from "../../lib/jukebox";
import { favourites, topArtists } from "../../lib/songMap";
import { useMost, type DragStat, type MemberStat } from "./RoomStats";
import { useJukebox } from "./session";

/** "Mostly k-pop, mostly energetic, and a lot of IU." of whatever is known. */
export function saying(genre?: string, mood?: string, artist?: string): string {
  const parts = [
    genre && `mostly ${genre}`,
    mood && `mostly ${mood}`,
    // Kept on one line: a name broken in two reads as two.
    artist && `a lot of ${artist.length < 24 ? artist.replace(/ /g, "\u00a0") : artist}`,
  ].filter((part): part is string => !!part);
  const last = parts.pop();
  if (!last) return "";
  return cap(parts.length ? `${parts.join(", ")}${parts.length > 1 ? "," : ""} and ${last}.` : `${last}.`);
}

/** What this server plays, counted: each list with the most first. */
export function useTaste(most: number) {
  const { serverId, top, songs, plays } = useJukebox();
  const drags = useMost<DragStat>(serverId, "dragStats", "count", most);
  const members = useMost<MemberStat>(serverId, "memberStats", "total", most);
  const artists = useMemo(() => topArtists(top), [top]);
  const genres = useMemo(() => favourites(songs, plays, "genres", most), [songs, plays, most]);
  const moods = useMemo(() => favourites(songs, plays, "moods", most), [songs, plays, most]);
  const people = useMemo(() => {
    const totals = new Map<string, number>();
    for (const { requestedBy, playCount } of top) {
      const name = requestedBy?.trim() || "Unknown";
      totals.set(name, (totals.get(name) ?? 0) + (playCount || 1));
    }
    return [...totals].sort((a, b) => b[1] - a[1]);
  }, [top]);
  return { artists, genres, moods, people, drags, members };
}
