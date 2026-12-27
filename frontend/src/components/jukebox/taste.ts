import { useMemo } from "react";
import { ago, cap } from "../../lib/jukebox";
import { ALIKE, favourites, playsText, reasonsFor, topArtists, type LikelySong } from "../../lib/songMap";
import { useMost, type DragStat, type MemberStat } from "./RoomStats";
import { useJukebox, type Jukebox } from "./session";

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

/** "Like Ditto, 6 plays here. Same artist, both k-pop": why a song is
 *  suggested, or, when it was played here before, how long ago that was. */
export function whyLikely({ songs, plays, songAt }: Jukebox, { index, because, heard }: LikelySong, now: number): string {
  const like = `Like ${songAt(because).title}, ${playsText(plays.get(because) ?? 0)} here`;
  // The two that weigh most: all of them would fill four lines.
  const why = reasonsFor(songs, because, index).filter((reason) => reason !== ALIKE).slice(0, 2);
  const rest = heard ? `Last played here ${ago(heard, now)}` : cap(why.join(", "));
  return rest ? `${like}. ${rest}` : like;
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
