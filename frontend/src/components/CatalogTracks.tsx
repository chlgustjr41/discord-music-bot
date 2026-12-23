import { useId, useMemo, useState } from "react";
import { useCatalogTracks, type CatalogTracksState } from "../hooks/useCatalog";
import { safeArtworkUrl } from "../lib/artwork";
import { sinceTime } from "../lib/catalog";
import { PROBLEMS, type MemberAccess } from "../lib/memberAccess";
import {
  TRACK_FILTERS,
  factsText,
  inFilter,
  matchesSearch,
  originText,
  safeTrackUrl,
  stateText,
  type TrackFilter,
} from "../lib/catalogTracks";
import type { CatalogTrack } from "../types";
import { MembersOnly, SectionStatus } from "./MembersOnly";
import { SongMap } from "./SongMap";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Music, Sprout, User } from "lucide-react";

const PAGE = 50;

interface Props {
  /** The bot's members-only address; null when it has none. */
  membersUrl: string | null;
  serverId: string;
  /** How many songs the catalog holds: when it changes, the list has too. */
  songs: number;
  /** Epoch seconds, kept fresh by the panel. */
  now: number;
  /** The link of the song playing now: marked on the map. */
  playingUrl?: string;
}

/** Every song in the catalog, with what the bot knows about it, and the map
 *  of them. */
export function CatalogTracks({ membersUrl, serverId, songs, now, playingUrl }: Props) {
  const id = useId();
  return (
    <section aria-labelledby={`${id}-songs`} className="space-y-2">
      <p id={`${id}-songs`} className="font-medium">
        Songs in the catalog
      </p>
      <MembersOnly url={membersUrl} serverId={serverId} what="the songs">
        {(access) => (
          <Songs
            access={access}
            songs={songs}
            now={now}
            playingUrl={playingUrl}
            labelledBy={`${id}-songs`}
          />
        )}
      </MembersOnly>
    </section>
  );
}

interface SongsProps extends Pick<Props, "songs" | "now" | "playingUrl"> {
  access: MemberAccess;
  labelledBy: string;
}

function Songs({ access, songs, now, playingUrl, labelledBy }: SongsProps) {
  const { tracks, total, problem } = useCatalogTracks(access, songs);
  // Someone who has left the server stops seeing songs from before, too.
  if (problem === "not-a-member" || tracks === undefined) {
    return <SectionStatus problem={problem} />;
  }
  return (
    <>
      <SongList tracks={tracks} total={total} problem={problem} now={now} labelledBy={labelledBy} />
      <SongMap access={access} tracks={tracks} playingUrl={playingUrl} />
    </>
  );
}

interface SongListProps extends CatalogTracksState {
  tracks: CatalogTrack[];
  now: number;
  labelledBy: string;
}

function SongList({ tracks, total, problem, now, labelledBy }: SongListProps) {
  const [filter, setFilter] = useState<TrackFilter>("all");
  const [search, setSearch] = useState("");
  const [shown, setShown] = useState(PAGE);

  const found = useMemo(
    () => tracks.filter((t) => matchesSearch(t, search)),
    [tracks, search],
  );
  const listed = useMemo(
    () => found.filter((t) => inFilter(t, filter, now)),
    [found, filter, now],
  );

  return (
    <>
      <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
        {TRACK_FILTERS.map(({ id: key, label }) => (
          <Button
            key={key}
            type="button"
            variant={filter === key ? "default" : "outline"}
            aria-pressed={filter === key}
            onClick={() => {
              setFilter(key);
              setShown(PAGE);
            }}
          >
            {key === "growth" && <Sprout aria-hidden="true" />}
            {key === "people" && <User aria-hidden="true" />}
            {label} ({found.filter((t) => inFilter(t, key, now)).length.toLocaleString("en-US")})
          </Button>
        ))}
      </div>
      <Input
        type="search"
        aria-label="Search the catalog's songs"
        placeholder="Search by title, artist, genre, mood or year"
        value={search}
        onChange={(e) => {
          setSearch(e.target.value);
          setShown(PAGE);
        }}
        className="h-11"
      />
      {listed.length === 0 ? (
        <p className="text-muted-foreground">
          {tracks.length === 0 ? "The catalog is empty so far." : "No songs match."}
        </p>
      ) : (
        // Focusable so the keyboard can scroll it.
        <div
          tabIndex={0}
          role="region"
          aria-label="Song list"
          className="max-h-112 overflow-y-auto rounded-lg border focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
        >
          <ul aria-labelledby={labelledBy} className="divide-y">
            {listed.slice(0, shown).map((track) => (
              <TrackRow key={track.id} track={track} now={now} />
            ))}
          </ul>
          {listed.length > shown && (
            <div className="border-t p-2">
              <Button
                type="button"
                variant="ghost"
                className="h-11 w-full"
                onClick={() => setShown((n) => n + PAGE)}
              >
                Show more ({(listed.length - shown).toLocaleString("en-US")} left)
              </Button>
            </div>
          )}
        </div>
      )}
      {(problem || total > tracks.length) && (
        <p className="text-xs text-muted-foreground">
          {problem
            ? PROBLEMS[problem]
            : `Only the newest ${tracks.length.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} songs are listed.`}
        </p>
      )}
    </>
  );
}

function TrackRow({ track, now }: { track: CatalogTrack; now: number }) {
  const artwork = safeArtworkUrl(track.thumbnail);
  const url = safeTrackUrl(track.url);
  const facts = factsText(track);
  const state = stateText(track);
  const tags = [...(track.genres ?? []), ...(track.moods ?? [])];
  const growth = track.origin === "growth";
  return (
    <li className="flex items-start gap-3 px-3 py-2">
      {artwork ? (
        <img src={artwork} alt="" loading="lazy" className="h-10 w-14 shrink-0 rounded object-cover" />
      ) : (
        <div className="flex h-10 w-14 shrink-0 items-center justify-center rounded bg-muted">
          <Music aria-hidden="true" className="h-4 w-4 text-muted-foreground" />
        </div>
      )}
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="break-words">
          {url ? (
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium underline-offset-4 hover:underline"
            >
              {track.title}
            </a>
          ) : (
            <span className="font-medium">{track.title}</span>
          )}
          {track.artist && <span className="text-muted-foreground"> — {track.artist}</span>}
        </p>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <Badge
            variant={growth ? "outline" : "secondary"}
            className={
              growth
                ? "border-emerald-600/50 text-emerald-700 dark:border-emerald-400/50 dark:text-emerald-300"
                : ""
            }
          >
            {growth ? <Sprout aria-hidden="true" /> : <User aria-hidden="true" />}
            {originText(track)}
          </Badge>
          <span>added {sinceTime(track.addedAt, now)}</span>
          {state && <span>{state}</span>}
        </div>
        {facts && <p className="text-xs text-muted-foreground">{facts}</p>}
        {tags.length > 0 && (
          <p className="text-xs break-words text-muted-foreground">{tags.join(", ")}</p>
        )}
      </div>
    </li>
  );
}
