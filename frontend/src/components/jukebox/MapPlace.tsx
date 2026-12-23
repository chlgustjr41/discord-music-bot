import { useDeferredValue, useMemo, useState } from "react";
import { many } from "../../lib/jukebox";
import { PROBLEMS } from "../../lib/memberAccess";
import { searchSongs } from "../../lib/songMap";
import { MapBeside, type Answer } from "./MapBeside";
import { MapChart } from "./MapChart";
import type { Shine } from "./mapView";
import { Members } from "./Members";
import { useJukebox, type Song } from "./session";

export interface MapPlaceProps {
  query: string;
  setQuery: (query: string) => void;
  /** A song to open the map at. */
  start: Song | null;
  phone: boolean;
}

/** Lines drawn from the lit songs to songs like them; more is a tangle. */
const SIMILAR_LIT = 40;
const MIGHT_LIKE = 16;

/** Place 3: the map of every song. */
export function MapPlace(props: MapPlaceProps) {
  const jb = useJukebox();
  if (jb.access && jb.placed && jb.land) return <SongMap {...props} />;
  const problem = jb.problem ?? jb.mapProblem;
  return (
    <div className="panel">
      <Members what="the map of songs">
        {() => (
          <div className="empty" style={{ padding: "20px 4px" }} role="status">
            {problem ? (
              <><h3>The map could not be loaded</h3><p>{PROBLEMS[problem]}</p></>
            ) : !jb.mapReady ? (
              <h3>Loading the map</h3>
            ) : (
              <>
                <h3>No map yet</h3>
                <p>A map of the songs appears here once the bot has described enough of them.</p>
              </>
            )}
          </div>
        )}
      </Members>
    </div>
  );
}

function SongMap({ query, setQuery, start, phone }: MapPlaceProps) {
  const jb = useJukebox();
  const { songs, placed, plays, likely, areas } = jb;
  // Typing stays quick while hundreds of songs are looked through.
  const q = useDeferredValue(query).trim();
  /** "What we play", or one area. */
  const [mode, setMode] = useState<"played" | number | null>(null);
  // By song, not by its place in the list: a new map renumbers them.
  const [chosenId, setChosenId] = useState<number | null>(null);

  const [asked, setAsked] = useState("");
  if (asked !== q) {
    setAsked(q);
    if (q) {
      setMode(null);
      setChosenId(null);
    }
  }
  const [came, setCame] = useState<Song | null>(null);
  const [visit, setVisit] = useState<{ index: number } | null>(null);
  if (came !== start) {
    setCame(start);
    const index = start ? jb.find(start) : -1;
    if (index >= 0) {
      setChosenId(songs[index].track.id);
      setMode(null);
      if (index < placed) setVisit({ index });
    }
  }

  const onMap = useMemo(() => songs.slice(0, placed), [songs, placed]);
  const counts = useMemo(() => {
    const out = areas.map(() => 0);
    for (const s of onMap) if (s.region in out) out[s.region] += 1;
    return out;
  }, [onMap, areas]);
  const chosen = useMemo(
    () => (chosenId === null ? -1 : songs.findIndex((s) => s.track.id === chosenId)),
    [songs, chosenId],
  );
  const track = jb.state.currentTrack;
  const now = track ? jb.find(track) : -1;

  const answer = useMemo((): Answer | null => {
    const most = (a: number, b: number) => (plays.get(b) ?? 0) - (plays.get(a) ?? 0);
    if (q) {
      const { matches, related } = searchSongs(songs, q);
      return {
        kind: "search", key: `search ${q}`, matches: [...matches].sort(most), similar: related,
        title: matches.length ? `${many(matches.length, "song")} found` : `Nothing matches “${q.slice(0, 30)}”`,
        none: "Try a mood, a genre or an artist.",
      };
    }
    if (mode === "played") {
      const matches = [...plays.keys()].filter((i) => i < placed).sort(most);
      return {
        kind: "played", key: "played", matches, similar: likely.slice(0, MIGHT_LIKE), title: "Played here",
        none: "None of the songs played here is on the map yet.",
      };
    }
    if (mode === null) return null;
    return {
      kind: "area", key: `area ${mode}`, similar: [], title: areas[mode] ?? "This area",
      matches: onMap.flatMap((s, i) => (s.region === mode ? [i] : [])).sort(most), none: "No songs here.",
    };
  }, [q, mode, songs, onMap, placed, plays, likely, areas]);
  const shine = useMemo(
    (): Shine | null => answer && {
      key: answer.key,
      matches: new Set(answer.matches.filter((i) => i < placed)),
      similar: new Map(answer.similar.slice(0, SIMILAR_LIT).filter((s) => s.index < placed && s.because < placed)
        .map((s) => [s.index, s.because])),
    },
    [answer, placed],
  );

  const pick = (index: number) => setChosenId(index < 0 ? null : songs[index].track.id);
  const names = areas.filter(Boolean).join("; ");
  return (
    <div className="map">
      <MapChart visit={visit} onPick={pick} played={mode === "played" && !q}
        label={`Map of ${many(placed, "song")} in ${many(areas.length, "area")}: ${names}.`}
        onPlayed={() => {
          setMode(mode === "played" && !q ? null : "played");
          setQuery("");
          setChosenId(null);
        }}
        scene={{
          songs: onMap, regions: jb.regions, areas, tones: areas.map((_, i) => jb.toneOf(i)), land: jb.land!, plays, shine,
          chosen: chosen < placed ? chosen : -1, now: now < placed ? now : -1,
          live: !!track && !jb.state.isPaused && jb.connected && !jb.resetting, phone,
        }} />
      <MapBeside answer={answer} chosen={chosen} now={now} counts={counts} phone={phone} onPick={pick}
        onArea={(region) => {
          setMode(region);
          setQuery("");
        }} />
    </div>
  );
}
