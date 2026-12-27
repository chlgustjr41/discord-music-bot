import { useId, useMemo, useState } from "react";
import { useCatalogTracks } from "../hooks/useCatalog";
import { useSongMap } from "../hooks/useSongMap";
import { useSeen, useSuggestions } from "../hooks/useSuggestions";
import { ago } from "../lib/jukebox";
import { favourites, joinSongs, playsOf, playsText, reasonsFor, topArtists } from "../lib/songMap";
import type { MemberAccess } from "../lib/memberAccess";
import type { MusicHistoryEntry, Track } from "../types";
import { MembersOnly, SectionStatus } from "./MembersOnly";
import { Plus } from "lucide-react";

const SUGGESTED = 8;

interface CatalogTasteProps {
  /** This server's most played songs (musicHistory). */
  history: MusicHistoryEntry[];
  busy: boolean;
  onAdd: (id: string, track: Partial<Track>) => void;
}

interface Props extends CatalogTasteProps {
  serverId: string;
  /** The bot's members-only address; null when it has none. */
  membersUrl: string | null;
}

/** What this server likes, from what it plays, and songs it might like next.
 *  The plays are on the open dashboard anyway; what the catalog adds to them
 *  is for members, and is read only while this is on screen. */
export function ChannelTaste({ serverId, membersUrl, ...taste }: Props) {
  const { history } = taste;
  if (history.length === 0) {
    return <p className="py-3 text-center text-xs text-muted-foreground">No plays recorded yet.</p>;
  }
  const [artist] = topArtists(history);
  return (
    <div className="space-y-3">
      <Facts facts={[
        ["Most played song", history[0].title, history[0].playCount || 1],
        ...(artist ? [["Favourite artist", ...artist] as Fact] : []),
      ]} />
      <MembersOnly
        url={membersUrl}
        serverId={serverId}
        what="its favourite genre and mood, and songs it might like"
      >
        {(access) => <CatalogTaste access={access} {...taste} />}
      </MembersOnly>
      <p className="text-xs text-muted-foreground">
        From this server's {history.length} most played songs, updated as music plays.
      </p>
    </div>
  );
}

type Fact = [label: string, value: string, plays: number];

function Facts({ facts }: { facts: Fact[] }) {
  if (facts.length === 0) return null;
  return (
    <dl className="grid grid-cols-2 gap-2">
      {facts.map(([label, value, count]) => (
        <div key={label} className="min-w-0 rounded-lg border p-3">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="font-medium break-words">{value}</dd>
          <dd className="text-xs text-muted-foreground">{playsText(count)}</dd>
        </div>
      ))}
    </dl>
  );
}

function CatalogTaste({ access, history, busy, onAdd }: CatalogTasteProps & { access: MemberAccess }) {
  const { tracks, problem } = useCatalogTracks(access, 0);
  const { map } = useSongMap(access);
  const id = useId();
  const [now] = useState(Date.now);
  const songs = useMemo(() => (map && tracks ? joinSongs(map.places, tracks) : []), [map, tracks]);
  const plays = useMemo(() => playsOf(songs, history), [songs, history]);
  const might = useSuggestions({
    access: problem === "not-a-member" ? null : access, songs, plays, recent: history,
  });
  const suggested = might.songs.slice(0, SUGGESTED);
  const seen = useSeen(suggested.map((s) => s.index), might.saw);

  // Someone who has left the server stops seeing songs from before, too.
  if (problem === "not-a-member" || tracks === undefined) {
    return <SectionStatus problem={problem} />;
  }
  const [genre] = favourites(songs, plays, "genres", 1);
  const [mood] = favourites(songs, plays, "moods", 1);
  const facts = [
    ...(genre ? [["Favourite genre", ...genre] as Fact] : []),
    ...(mood ? [["Favourite mood", ...mood] as Fact] : []),
  ];

  return (
    <div className="space-y-3">
      <Facts facts={facts} />
      <div>
        <p id={id} className="text-sm font-medium">You might like</p>
        {map === undefined || !might.ready ? (
          <p className="py-2 text-xs text-muted-foreground">Looking for songs…</p>
        ) : suggested.length === 0 ? (
          <p className="py-2 text-xs text-muted-foreground">
            {might.resting
              ? "That was all for now. Songs take a break once you have seen or played them, and come back later."
              : "No suggestions yet. They come from songs in the catalog that are close to what you play."}
          </p>
        ) : (
          <ul aria-labelledby={id} className="space-y-1" ref={seen}>
            {suggested.map(({ index, because, heard }) => {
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
                      {heard ? `last played ${ago(heard, now)}` : reasonsFor(songs, because, index).join(", ")}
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
    </div>
  );
}
