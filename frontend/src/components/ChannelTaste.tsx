import { useId, useMemo } from "react";
import { useCatalogTracks } from "../hooks/useCatalog";
import { useSongMap } from "../hooks/useSongMap";
import {
  favourites, joinSongs, playsOf, playsText, predictSongs, reasonsFor, topArtists,
} from "../lib/songMap";
import type { MusicHistoryEntry, Track } from "../types";
import { Plus } from "lucide-react";

const SUGGESTED = 8;

interface Props {
  /** This server's most played songs (musicHistory). */
  history: MusicHistoryEntry[];
  busy: boolean;
  onAdd: (id: string, track: Partial<Track>) => void;
}

/** What this server likes, from what it plays, and songs it might like next.
 *  The catalog is read only while this is on screen. */
export function ChannelTaste({ history, busy, onAdd }: Props) {
  const { tracks } = useCatalogTracks(true);
  const map = useSongMap(true);
  const id = useId();
  const songs = useMemo(() => (map && tracks ? joinSongs(map.places, tracks) : []), [map, tracks]);
  const plays = useMemo(() => playsOf(songs, history), [songs, history]);
  const suggested = useMemo(
    () => predictSongs(songs, plays).filter(({ index }) => songs[index].track.url).slice(0, SUGGESTED),
    [songs, plays],
  );

  if (history.length === 0) {
    return <p className="py-3 text-center text-xs text-muted-foreground">No plays recorded yet.</p>;
  }
  const [artist] = topArtists(history);
  const [genre] = favourites(songs, plays, "genres", 1);
  const [mood] = favourites(songs, plays, "moods", 1);
  const facts: [string, string, number][] = [
    ["Most played song", history[0].title, history[0].playCount || 1],
    ...(artist ? [["Favourite artist", ...artist] as [string, string, number]] : []),
    ...(genre ? [["Favourite genre", ...genre] as [string, string, number]] : []),
    ...(mood ? [["Favourite mood", ...mood] as [string, string, number]] : []),
  ];

  return (
    <div className="space-y-3">
      <dl className="grid grid-cols-2 gap-2">
        {facts.map(([label, value, count]) => (
          <div key={label} className="min-w-0 rounded-lg border p-3">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="font-medium break-words">{value}</dd>
            <dd className="text-xs text-muted-foreground">{playsText(count)}</dd>
          </div>
        ))}
      </dl>
      <div>
        <p id={id} className="text-sm font-medium">You might like</p>
        {map === undefined || tracks === undefined ? (
          <p className="py-2 text-xs text-muted-foreground">Looking for songs…</p>
        ) : suggested.length === 0 ? (
          <p className="py-2 text-xs text-muted-foreground">
            No suggestions yet. They come from songs in the catalog that are close to what you play.
          </p>
        ) : (
          <ul aria-labelledby={id} className="space-y-1">
            {suggested.map(({ index, because }) => {
              const { track } = songs[index];
              const why = songs[because].track;
              return (
                <li key={track.id} className="flex items-center gap-2 rounded-md p-2 hover:bg-muted/50">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">
                      {track.title}
                      <span className="font-normal text-muted-foreground"> — {track.artist}</span>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      Like {why.title}, {playsText(plays.get(because) ?? 1)} here:{" "}
                      {reasonsFor(songs, because, index).join(", ")}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onAdd(`taste-${track.id}`, track)}
                    disabled={busy}
                    aria-label={`Add ${track.title} to the queue`}
                    title="Add to queue"
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-input text-muted-foreground transition-colors hover:border-primary hover:text-primary disabled:opacity-40"
                  >
                    <Plus aria-hidden="true" className="h-4 w-4" />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        From this server's {history.length} most played songs, updated as music plays.
      </p>
    </div>
  );
}
