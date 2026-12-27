import { useDeferredValue, useId, useMemo, useState } from "react";
import { useSongMap, useTopPlays } from "../hooks/useSongMap";
import { useSeen, useSuggestions, type Suggestions } from "../hooks/useSuggestions";
import { safeTrackUrl } from "../lib/catalogTracks";
import { ago } from "../lib/jukebox";
import type { MemberAccess } from "../lib/memberAccess";
import {
  joinSongs,
  playsOf,
  playsText,
  reasonsFor,
  searchSongs,
  topArtists,
  type Lit,
  type MapRegion,
  type MapSong,
} from "../lib/songMap";
import type { CatalogTrack } from "../types";
import { LIT_COLOR, RELATED_COLOR, SongMapCanvas } from "./SongMapCanvas";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Headphones } from "lucide-react";

const LISTED = 8;

interface Props {
  access: MemberAccess;
  /** The catalog's songs (useCatalogTracks). */
  tracks: CatalogTrack[];
  /** The link of the song playing now, if any. */
  playingUrl?: string;
}

const count = (n: number, one: string) => `${n.toLocaleString("en-US")} ${n === 1 ? one : `${one}s`}`;

/** Every described song as a dot, similar ones side by side: search it, see
 *  what this server plays on it, point at a dot to read about the song. */
export function SongMap({ access, tracks, playingUrl }: Props) {
  const { map, problem } = useSongMap(access);
  const plays100 = useTopPlays(access.serverId);
  const history = useMemo(() => plays100 ?? [], [plays100]);
  const [search, setSearch] = useState("");
  const [ours, setOurs] = useState(false);
  // By track, not by position: a new map renumbers the songs.
  const [chosen, setChosen] = useState<number | null>(null);
  const [now] = useState(Date.now);
  const asked = useDeferredValue(search);
  const id = useId();

  const songs = useMemo(() => (map ? joinSongs(map.places, tracks) : []), [map, tracks]);
  const plays = useMemo(() => playsOf(songs, history), [songs, history]);
  const artists = useMemo(
    () => new Map(topArtists(history).map(([name], i) => [name.toLowerCase(), i + 1])),
    [history],
  );
  const might = useSuggestions({ access, songs, plays, recent: history });
  const lit = useMemo((): Lit | null => {
    if (asked.trim()) return searchSongs(songs, asked);
    if (!ours) return null;
    return { matches: [...plays.keys()], related: might.songs.slice(0, 20) };
  }, [songs, asked, ours, plays, might.songs]);

  if (map === undefined && !problem) {
    return <p className="text-muted-foreground">Loading the map…</p>;
  }
  if (songs.length === 0) {
    return (
      <p className="text-muted-foreground">
        A map of the songs appears here once the bot has described enough of them.
      </p>
    );
  }

  const position = (test: (song: MapSong) => boolean) => {
    const found = songs.findIndex(test);
    return found < 0 ? null : found;
  };
  const selected = chosen === null ? null : position((s) => s.track.id === chosen);
  const playing = playingUrl ? position((s) => s.track.url === playingUrl) : null;
  const regions = map?.regions ?? [];
  const about = (index: number, links: boolean) => (
    <SongDetails songs={songs} index={index} regions={regions} plays={plays}
      artistRank={artists.get((songs[index].track.artist ?? "").trim().toLowerCase())}
      links={links} />
  );

  const searching = asked.trim() !== "";
  const summary = !lit
    ? ""
    : searching
      ? lit.matches.length === 0
        ? `Nothing matches “${asked.trim()}”.`
        : `${count(lit.matches.length, "song")} found, ${count(lit.related.length, "similar song")} nearby.`
      : lit.matches.length === 0
        ? "None of the songs this server played is on the map yet."
        : `${count(lit.matches.length, "song")} on the map played here, ${count(lit.related.length, "song")} you might like.`;

  return (
    <section aria-labelledby={`${id}-map`} className="space-y-2">
      <p id={`${id}-map`} className="font-medium">Map of songs</p>
      <p className="text-muted-foreground">
        Each dot is a song; songs that are alike sit close together. Point at one to see what it is
        like and what is similar to it. Larger dots are played more on this server.
      </p>
      <div className="flex flex-wrap gap-2">
        <Input
          type="search"
          aria-label="Search the map"
          placeholder="Try a mood, a genre, an artist or an instrument"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="h-11 min-w-52 flex-1"
        />
        <Button
          type="button"
          variant={ours && !searching ? "default" : "outline"}
          aria-pressed={ours && !searching}
          className="h-11"
          onClick={() => {
            setOurs(searching || !ours);
            setSearch("");
          }}
        >
          <Headphones aria-hidden="true" />
          What we play
        </Button>
      </div>
      <SongMapCanvas
        songs={songs} regions={regions} lit={lit} plays={plays} playing={playing}
        selected={selected}
        onSelect={(i) => setChosen(i === null ? null : songs[i].track.id)}
        label={`Map of ${count(songs.length, "song")} in ${count(regions.length, "region")}: ${
          regions.map((r) => r.name).filter(Boolean).join("; ")}. ${summary}`}
        tooltip={(i) => about(i, false)}
      />
      <p role="status" className="min-h-4 text-xs text-muted-foreground">{summary}</p>
      {lit && lit.matches.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2">
          <SongButtons
            title={searching ? "Found" : "Played here"} color={LIT_COLOR} onChoose={setChosen}
            songs={songs} rows={[...lit.matches]
              .sort((a, b) => (plays.get(b) ?? 0) - (plays.get(a) ?? 0))
              .map((index) => ({ index, note: plays.has(index) ? playsText(plays.get(index)!) : "" }))}
          />
          <SongButtons
            title={searching ? "Similar to those" : "You might like"} color={RELATED_COLOR}
            onChoose={setChosen} songs={songs} saw={searching ? undefined : might.saw}
            rows={lit.related.map(({ index, because, heard }) => ({
              index,
              note: `like ${songs[because].track.title}: ${
                heard ? `last played ${ago(heard, now)}` : reasonsFor(songs, because, index).join(", ")}`,
            }))}
          />
        </div>
      )}
      {playing !== null && (
        <Button type="button" variant="ghost" onClick={() => setChosen(songs[playing].track.id)}>
          Playing now: {songs[playing].track.title}
        </Button>
      )}
      {selected !== null && (
        <div className="rounded-lg border p-3" role="region" aria-label="Chosen song">
          {about(selected, true)}
        </div>
      )}
    </section>
  );
}

function SongButtons({ title, color, songs, rows, onChoose, saw }: {
  title: string;
  color: string;
  songs: MapSong[];
  rows: { index: number; note: string }[];
  onChoose: (id: number) => void;
  /** Told which of them were looked at, for songs to like. */
  saw?: Suggestions["saw"];
}) {
  const id = useId();
  const seen = useSeen(saw ? rows.slice(0, LISTED).map((row) => row.index) : [], saw ?? (() => {}));
  if (rows.length === 0) return null;
  return (
    <div>
      <p id={id} className="flex items-center gap-2 text-xs font-medium">
        <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full" style={{ background: color }} />
        {title}
      </p>
      <ul aria-labelledby={id} ref={seen}>
        {rows.slice(0, LISTED).map(({ index, note }) => {
          const { track } = songs[index];
          return (
            <li key={track.id}>
              <button
                type="button"
                onClick={() => onChoose(track.id)}
                className="min-h-11 w-full rounded-md px-2 py-1 text-left hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
              >
                <span className="block truncate text-sm">
                  {track.title}
                  {track.artist && <span className="text-muted-foreground"> — {track.artist}</span>}
                </span>
                {note && <span className="block text-xs text-muted-foreground">{note}</span>}
              </button>
            </li>
          );
        })}
      </ul>
      {rows.length > LISTED && (
        <p className="px-2 text-xs text-muted-foreground">
          and {(rows.length - LISTED).toLocaleString("en-US")} more on the map
        </p>
      )}
    </div>
  );
}

function SongDetails({ songs, index, regions, plays, artistRank, links }: {
  songs: MapSong[];
  index: number;
  regions: MapRegion[];
  plays: Map<number, number>;
  artistRank?: number;
  links: boolean;
}) {
  const { track, region, closest } = songs[index];
  const url = links ? safeTrackUrl(track.url) : null;
  const area = regions[region]?.name;
  const played = plays.get(index);
  const tags = [...(track.genres ?? []), ...(track.moods ?? [])];
  return (
    <div className="space-y-1.5 text-xs">
      <p className="text-sm break-words">
        {url ? (
          <a href={url} target="_blank" rel="noopener noreferrer"
            className="font-medium underline underline-offset-4">
            {track.title}
          </a>
        ) : (
          <span className="font-medium">{track.title}</span>
        )}
        {track.artist && <span className="text-muted-foreground"> — {track.artist}</span>}
      </p>
      <p className="text-muted-foreground">
        {[
          track.year ? String(track.year) : "",
          played ? `${playsText(played)} here` : "not among this server's most played",
          artistRank && artistRank <= 10 ? `#${artistRank} artist here` : "",
        ].filter(Boolean).join(" · ")}
      </p>
      {track.about && <p className="break-words">{track.about}</p>}
      {tags.length > 0 && <p className="text-muted-foreground">{tags.join(", ")}</p>}
      {area && <p className="text-muted-foreground">In the area “{area}”</p>}
      {closest.length > 0 && (
        <div>
          <p className="font-medium">Most similar</p>
          <ul className="space-y-0.5">
            {closest.slice(0, links ? 6 : 3).map((c) => (
              <li key={c.index} className="break-words">
                {songs[c.index].track.title}
                <span className="text-muted-foreground">
                  {" "}— {reasonsFor(songs, index, c.index).join(", ")}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
