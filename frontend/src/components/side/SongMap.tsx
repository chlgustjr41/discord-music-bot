import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Ellipsis, Headphones, Maximize2, Minus, Play, Plus, Search } from "lucide-react";
import { cap, many } from "../../lib/jukebox";
import { SEARCH_QUERY_MAX } from "../../lib/limits";
import { PROBLEMS } from "../../lib/memberAccess";
import { reasonsFor, searchSongs } from "../../lib/songMap";
import { stateText } from "../../lib/catalogTracks";
import { MapEngine } from "../jukebox/mapEngine";
import type { MapStyle, Scene, Shine } from "../jukebox/mapView";
import { useJukebox, type Song } from "../jukebox/session";
import { useMedia } from "../jukebox/feel";
import { useSide } from "./context";
import { IconButton, Nothing, Picture, Seek } from "./kit";
import { Members } from "./Members";
import { openMenu } from "./menus";
import { AddOne } from "./SongList";
import { SongFull } from "./SongFull";
import { songMenu } from "./songMenus";
import { cx, morph } from "./tools";

/** The song map: songs that sound alike lie close together, and lines part
 *  the kinds of music. */
export function SongMap({ start }: { start: Song | null }) {
  const jb = useJukebox();
  if (jb.access && jb.placed && jb.land) return <Chart start={start} />;
  const problem = jb.problem ?? jb.mapProblem;
  return (
    <Members what="The song map">
      {() => problem ? <Nothing title="The map did not come"><p role="alert">{PROBLEMS[problem]}</p></Nothing>
        : !jb.mapReady ? <p className="hint big" role="status">Loading the map…</p>
        : <Nothing title="No map yet"><p>It appears here once the bot has described enough songs.</p></Nothing>}
    </Members>
  );
}

/** The colours and sizes that side.css gives, for the canvas. */
function styleFrom(el: Element, phone: boolean): MapStyle {
  const css = getComputedStyle(el);
  const of = (name: string) => css.getPropertyValue(`--${name}`).trim();
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const tones = [0, 1, 2, 3, 4].map((i) => of(`t${i}`));
  const [name, sign] = [rem * 1.0625, rem * (phone ? 1.0625 : 1.25)];
  const side = phone ? 18 : 34;
  return {
    dots: tones, signs: tones, noDot: of("soft"), noSign: of("soft"), quietSign: of("soft"),
    dim: of("line"), words: of("ink"), halo: of("panel"), mark: of("ink"), line: of("metal-low"),
    now: of("live"), ring: of("live"), glow: "",
    hole: false, light: false, dot: phone ? 6 : 7.5,
    nameFont: `600 ${name}px ${css.fontFamily}`, nameHalf: Math.round(name * 0.6), nameBase: Math.round(name * 0.94),
    signFont: `700 ${sign}px ${css.fontFamily}`, signHalf: Math.round(sign * 0.62),
    edge: { side, top: side, low: side, foot: 6 },
    // The buttons for closer and further away; "Whole map" stands beside them.
    corners: (W, H, k) => [[W - (k > 1.01 ? 250 : 135), H - 76, W, H]],
  };
}

const TALK = "Songs that sound alike are close together. Press a dot to see its song, or a kind of music to go closer.";
/** Songs shown under "Sounds like". */
const CLOSE = 3;

function Chart({ start }: { start: Song | null }) {
  const jb = useJukebox();
  const side = useSide();
  const { songs, placed, areas, plays, land } = jb;
  const { choices } = side;
  const phone = useMedia("(max-width: 760px)");
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const engine = useRef<MapEngine | null>(null);

  const [text, setText] = useState("");
  // Typing stays quick while hundreds of songs are looked through.
  const q = useDeferredValue(text).trim();
  const [ours, setOurs] = useState(false);
  // By song, not by its place in the list: a new map renumbers them.
  const [chosenId, setChosenId] = useState<number | null>(() => {
    const index = start ? jb.find(start) : -1;
    return index >= 0 ? songs[index].track.id : null;
  });
  const [pointed, setPointed] = useState(-1);
  const [zoom, setZoom] = useState({ k: 1, most: 5 });
  const [style, setStyle] = useState<MapStyle | null>(null);

  const chosen = useMemo(
    () => (chosenId === null ? -1 : songs.findIndex((s) => s.track.id === chosenId)), [songs, chosenId]);
  const point = pointed < placed ? pointed : -1;
  const shown = chosen >= 0 ? chosen : point;
  const onMap = useMemo(() => songs.slice(0, placed), [songs, placed]);
  const counts = useMemo(() => areas.map((_, i) => onMap.filter((s) => s.region === i).length), [areas, onMap]);

  // The floating panel with all of the song, and what it is drawn into: the
  // panes cut off whatever reaches over their edge.
  const [full, setFull] = useState<Element | null>(null);
  if (full && chosen < 0) setFull(null);
  const expand = () => {
    pick(shown);
    const page = box.current?.closest(".sd") ?? null;
    morph("about", () => setFull(page));
  };
  const shrink = () => {
    // The keys go back to where they came from, unless they are elsewhere on
    // the page. A button that was pressed and is off since has left them nowhere.
    const at = document.activeElement;
    const back = !at || at === document.body || !!at.closest(".song-full");
    morph("beside", () => setFull(null));
    if (back) setTimeout(() => document.querySelector<HTMLElement>(".sd [data-expand]")?.focus({ preventScroll: true }), 60);
  };
  const pick = (index: number) => {
    // A press beside the dots puts the panel away first, and then the song.
    if (index < 0 && full) shrink();
    else setChosenId(index < 0 ? null : songs[index].track.id);
  };

  const matches = useMemo(() => (q ? searchSongs(songs, q).matches : ours ? [...plays.keys()] : null), [q, ours, songs, plays]);
  const shine = useMemo(
    (): Shine | null => matches && {
      key: q || "ours", matches: new Set(matches.filter((i) => i < placed)), similar: new Map(),
    },
    [matches, q, placed],
  );

  // The last song stays in sight for a moment, so that nothing flickers from dot to dot.
  const soon = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hooks = useRef({ pick });
  useEffect(() => {
    hooks.current = { pick };
  });
  useEffect(() => {
    if (!canvas.current) return;
    const made = new MapEngine(canvas.current, {
      onPoint: (index) => {
        clearTimeout(soon.current);
        if (index >= 0) setPointed(index);
        else soon.current = setTimeout(() => setPointed(-1), 240);
      },
      onPick: (index) => hooks.current.pick(index),
      onZoom: (k, most) => setZoom({ k, most }),
      onSign: (area) => made.enter(area),
    });
    engine.current = made;
    return () => {
      clearTimeout(soon.current);
      made.destroy();
    };
  }, []);
  // Its colours and letters are the page's: read once they are in place.
  useEffect(() => {
    if (box.current) setStyle(styleFrom(box.current, phone));
  }, [phone, choices.look, choices.size]);

  const tones = areas.map((_, i) => jb.toneOf(i));
  const now = side.now && !side.now.waiting ? jb.find(side.now.song) : -1;
  const scene: Scene | null = style && land && {
    songs: onMap, regions: jb.regions, areas, tones, land, plays, shine, style, phone,
    chosen: chosen < placed ? chosen : -1, point, now: now < placed ? now : -1,
    live: !jb.state.isPaused && jb.connected && !jb.resetting,
  };
  useEffect(() => {
    if (scene) engine.current?.show(scene);
  });
  // Come from "Show on the song map": go there.
  const first = useRef(chosen);
  const ready = !!style;
  useEffect(() => {
    if (ready && first.current >= 0 && first.current < placed) engine.current?.visit(first.current);
    first.current = -1;
  }, [ready, placed]);

  // It is on the map already: nothing to show there.
  const menuFor = (song: Song) => songMenu(side, jb, { ...song, region: -1 });
  const hint = !matches ? TALK
    : !matches.length ? (ours ? "None of the songs played here is on the map yet." : "No song found. Try another word.")
    : ours ? `${many(matches.length, "song")} were played here. The bigger the dot, the more often.`
    : `${many(matches.length, "song")} found. ${matches.length === 1 ? "It is the bright dot" : "They are the bright dots"}.`;
  const song = shown >= 0 ? jb.songAt(shown) : null;
  return (
    <div className="map">
      <Seek className="find" words={`${ours} ${text.trim()}`}>
        <label className="field">
          <Search aria-hidden="true" size={28} />
          <input type="search" value={text} maxLength={SEARCH_QUERY_MAX} autoComplete="off" data-find
            placeholder="Find a song on the map" aria-label="Find a song on the map"
            onChange={(e) => {
              setText(e.target.value);
              setChosenId(null);
              setOurs(false);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && matches?.length) pick(matches[0]);
            }} />
        </label>
        <button type="button" className={cx("btn", ours && "on")} aria-pressed={ours} aria-label="What we play"
          onClick={() => {
            setOurs(!ours);
            setText("");
            setChosenId(null);
          }}>
          <Headphones aria-hidden="true" size={24} /><span>What we play</span>
        </button>
      </Seek>
      {/* The longest text keeps the room, so that the map never moves. */}
      <p className="hint steady"><span role="status">{hint}</span><span aria-hidden="true">{TALK}</span></p>
      <div className="map-body">
        <div className={cx("chart", zoom.k > 1.01 && "near")} ref={box}>
          <canvas ref={canvas} tabIndex={0} role="application"
            aria-label={`Map of ${many(placed, "song")} in ${many(areas.length, "area")}. Arrow keys go from song to song, Enter chooses one, plus and minus zoom.`}
            onContextMenu={(e) => {
              const index = engine.current?.at(e) ?? -1;
              if (index < 0) return;
              pick(index);
              openMenu(e, menuFor(jb.songAt(index)));
            }} />
          <div className="zoom">
            <button type="button" aria-label="Closer" title="Closer" disabled={zoom.k >= zoom.most}
              onClick={() => engine.current?.glide(1.6)}><Plus aria-hidden="true" size={28} /></button>
            <button type="button" aria-label="Further away" title="Further away" disabled={zoom.k <= 1.01}
              onClick={() => engine.current?.glide(1 / 1.6)}><Minus aria-hidden="true" size={28} /></button>
            {zoom.k > 1.01 && <button type="button" className="whole" onClick={() => engine.current?.glide(0.01)}>Whole map</button>}
          </div>
        </div>
        <aside className={cx("about", song && "full", full && "away")} aria-live="polite" aria-label={song ? "The song" : "Kinds of music"}>
          {song ? (
            <About index={shown} song={song} pick={pick} more={(el) => openMenu(el, menuFor(song))} expand={expand} />
          ) : (
            <>
              <h2>Pick a kind of music</h2>
              <ul className="areas">
                {areas.map((name, i) => (
                  <li key={i}>
                    <button type="button" onClick={() => engine.current?.enter(i)}>
                      <i className={`t${tones[i] < 0 ? "x" : tones[i]}`} /><b>{name}</b><span>{counts[i]}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </aside>
      </div>
      {full && song && createPortal(
        <SongFull index={shown} pick={pick} more={(el) => openMenu(el, menuFor(song))} close={shrink} />, full)}
    </div>
  );
}

/** The song that is pointed at, or chosen: in short. SongFull has the rest. */
function About({ index, song, pick, more, expand }: {
  index: number;
  song: Song;
  pick: (index: number) => void;
  more: (el: Element) => void;
  expand: () => void;
}) {
  const jb = useJukebox();
  const { playSong } = useSide();
  const { track, closest, region } = jb.songs[index];
  const plays = jb.plays.get(index);
  // The first of what the bot wrote of it; the kinds of music when it wrote nothing.
  const words = track.about?.trim().split(/[.;]\s/)[0].replace(/\.$/, "") ||
    cap([...(track.genres ?? []).slice(0, 2), ...(track.moods ?? []).slice(0, 2)].join(", "));
  const heard = plays ? `Played ${many(plays, "time")} here.` : "";
  const state = song.url ? "" : `${stateText(track)}.`;
  return (
    <>
      <Picture song={song} big />
      <h2>{song.title}</h2>
      <p className="who">{[song.artist, track.year].filter(Boolean).join(", ")}</p>
      <p>{[words && `${words}.`, heard, region < 0 && "Not on the map yet.", state].filter(Boolean).join(" ")}</p>
      <div className="acts">
        <IconButton icon={Play} tip="Play now" disabled={!jb.connected || !song.url} onClick={() => playSong(song)} />
        <AddOne song={song} />
        <IconButton icon={Ellipsis} tip="More for this song" onClick={(e) => more(e.currentTarget)} />
        <IconButton icon={Maximize2} tip="Show everything about this song" onClick={expand} data-expand />
      </div>
      {closest.length > 0 && (
        <>
          <h3>Sounds like</h3>
          <ul>
            {closest.slice(0, CLOSE).map((c) => {
              const other = jb.songAt(c.index);
              return (
                <li key={c.index}>
                  <button type="button" onClick={() => pick(c.index)} title={cap(reasonsFor(jb.songs, index, c.index).join(", "))}>
                    <Picture song={other} /><span><b>{other.title}</b><span>{other.artist}</span></span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </>
  );
}
