import { useId, useMemo, useState } from "react";
import type { CatalogTracksState } from "../hooks/useCatalog";
import { safeArtworkUrl } from "../lib/artwork";
import { sinceTime } from "../lib/catalog";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Music, Sprout, User } from "lucide-react";

const PAGE = 50;

interface Props {
  /** The songs (useCatalogTracks), shared with the map. */
  catalog: CatalogTracksState;
  /** Epoch seconds, kept fresh by the panel. */
  now: number;
  /** The newest songs, by name only: shown when the bot publishes no list. */
  fallback: { title: string; artist: string }[];
}

/** Every song in the catalog, with what the bot knows about it. */
export function CatalogTracks({ catalog, now, fallback }: Props) {
  const { tracks, total, incomplete } = catalog;
  const [filter, setFilter] = useState<TrackFilter>("all");
  const [search, setSearch] = useState("");
  const [shown, setShown] = useState(PAGE);
  const id = useId();

  const found = useMemo(
    () => (tracks ?? []).filter((t) => matchesSearch(t, search)),
    [tracks, search],
  );
  const listed = useMemo(
    () => found.filter((t) => inFilter(t, filter, now)),
    [found, filter, now],
  );

  if (tracks === undefined) {
    return <p className="text-muted-foreground">Loading songs…</p>;
  }
  if (tracks === null) {
    if (fallback.length === 0) return null;
    return (
      <section aria-labelledby={`${id}-recent`} className="space-y-1">
        <p id={`${id}-recent`} className="font-medium">
          Recently added
        </p>
        <ul aria-labelledby={`${id}-recent`} className="space-y-0.5 text-xs">
          {fallback.map((song, i) => (
            <li key={i} className="truncate">
              {song.title}
              {song.artist && <span className="text-muted-foreground"> — {song.artist}</span>}
            </li>
          ))}
        </ul>
      </section>
    );
  }

  return (
    <section aria-labelledby={`${id}-songs`} className="space-y-2">
      <p id={`${id}-songs`} className="font-medium">
        Songs in the catalog
      </p>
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
          <ul aria-labelledby={`${id}-songs`} className="divide-y">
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
      {(incomplete || total > tracks.length) && (
        <p className="text-xs text-muted-foreground">
          {incomplete
            ? "Some songs could not be loaded. Close and open this panel to try again."
            : `Only the newest ${tracks.length.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} songs are listed.`}
        </p>
      )}
    </section>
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
