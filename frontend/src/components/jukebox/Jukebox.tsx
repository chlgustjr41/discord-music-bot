import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Link } from "react-router-dom";
import { ChevronDown, Disc3, ListMusic, Map as MapIcon, Music, Search, SkipForward, Users, X, type LucideIcon } from "lucide-react";
import { useAiBuild } from "../../hooks/useAiBuild";
import { isFinished } from "../../lib/aiBuild";
import { many } from "../../lib/jukebox";
import { isAllowedPhotoUrl, isAnonymousId, type Participant } from "../../lib/presence";
import type { ServerState } from "../../types";
import type { LogEntry } from "../../hooks/useActivityToasts";
import { Disc } from "./Disc";
import { typing, useMedia } from "./feel";
import { Dialog } from "./kit";
import { Listen } from "./Listen";
import { MapPlace } from "./MapPlace";
import { HOUSE } from "./parts";
import { PlaylistEdit } from "./PlaylistEdit";
import { Playlists } from "./Playlists";
import { Before, Queue, Toast } from "./QueuePane";
import { Room } from "./Room";
import {
  JukeboxContext, useJukebox, useProgress, useSession,
  type Draft, type GoTo, type Place, type RoomTab, type Song,
} from "./session";
import { Songs } from "./Songs";
import { Well } from "./Well";

const PLACES: [Place, string, LucideIcon][] = [
  ["songs", "Songs", Music],
  ["playlists", "Playlists", ListMusic],
  ["map", "Map", MapIcon],
  ["room", "The room", Users],
];

export interface JukeboxProps {
  serverId: string;
  sessionCode: string;
  state: ServerState;
  people: Participant[];
  /** Which of the people is this browser. */
  selfId: string | null;
  resetting: boolean;
  /** What happened on this page since it was opened. */
  log: LogEntry[];
  onReset: () => void;
  onEnd: () => void;
  /** Turn over to the original design; rejects when it could not be loaded. */
  onTurn: () => Promise<void>;
  /** The pointer is on the way there: a moment to load it ahead of the press. */
  onNearTurn: () => void;
}

const TURN_MS = 7000;
/** About how wide a name is in the sign's lettering, in ems; Korean, Japanese
 *  and Chinese characters take more than twice the room of a Latin letter. */
const emsOf = (name: string) => [...name].reduce((sum, c) => sum + (c >= "\u2e80" ? 1 : 0.39), 0);

/**
 * The name over the door: "‹server› Radio", turning every few seconds to
 * "‹voice channel› Radio" and back. Pointing at the name (or focusing it)
 * holds it still and shows both in full. "Radio" itself turns the whole
 * dashboard over to its original design.
 */
function Sign({ server, channel, onTurn, onNearTurn }: {
  server?: string;
  channel?: string;
  onTurn: () => void;
  onNearTurn: () => void;
}) {
  const names = [server, channel].map((n) => n?.trim() ?? "").filter(Boolean);
  const [turns, setTurns] = useState(0);
  const [held, setHeld] = useState(false);
  const several = names.length > 1;
  // Sized for the longer of the two, so the sign does not change as it turns.
  const ems = Math.max(emsOf(HOUSE), ...names.map(emsOf));
  useEffect(() => {
    if (!several || held) return;
    const timer = setInterval(() => setTurns((n) => n + 1), TURN_MS);
    return () => clearInterval(timer);
  }, [several, held]);
  const hold = { onPointerEnter: () => setHeld(true), onPointerLeave: () => setHeld(false), onFocus: () => setHeld(true), onBlur: () => setHeld(false) };
  return (
    <div className="sign">
      <h1 style={{ "--ems": ems } as CSSProperties}>
        {names.length ? (
          <span className="name" tabIndex={0} {...hold}>
            <span className="sr">{names.join(", ")}</span>
            <span className={"turn" + (turns ? " in" : "")} key={turns} aria-hidden="true">{names[turns % names.length]}</span>
          </span>
        ) : HOUSE}{" "}
        <button type="button" className="radio" data-turn-over title="Turn over to the original design"
          onPointerEnter={onNearTurn} onFocus={onNearTurn} onClick={onTurn}>
          Radio
        </button>
      </h1>
      {names.length > 0 && (
        <div className="whole" role="tooltip">
          <dl>
            {server?.trim() && (<><dt>Server</dt><dd>{server.trim()}</dd></>)}
            <dt>Voice channel</dt>
            <dd>{channel?.trim() || "Not connected"}</dd>
          </dl>
        </div>
      )}
    </div>
  );
}

/** A person's letter; for one without a name, the number they go by, since a
 *  row of "Anonymous" would otherwise be the same letter over and over. */
const letterOf = (p: Participant) =>
  (isAnonymousId(p.uid) && /^Anonymous (\d+)$/.exec(p.name)?.[1]) || (p.name.trim()[0] ?? "?").toUpperCase();

/** Who is in the room, as a row of small records. */
function Crowd({ people, selfId, max }: {
  people: Participant[];
  selfId: string | null;
  /** How many there is room for beside the name over the door. */
  max: number;
}) {
  if (!people.length) return null;
  const said = people.map((p) => p.name + (p.focused ? "" : ", away")).join("; ");
  // "+1" would take the room of the one person it stands for.
  const shown = people.length > max + 1 ? max : people.length;
  return (
    <div className="crowd" role="img" aria-label={`In the room: ${said}`}>
      {people.slice(0, shown).map((p) => (
        <span key={p.uid} className={"disc" + (p.focused ? "" : " away")}
          title={p.name + (p.uid === selfId ? " (you)" : p.focused ? "" : ", away")}>
          {isAllowedPhotoUrl(p.photoURL) ? (
            <img src={p.photoURL!} alt="" referrerPolicy="no-referrer"
              style={{ width: "100%", height: "100%", borderRadius: "50%", objectFit: "cover" }} />
          ) : letterOf(p)}
        </span>
      ))}
      {people.length > shown && <span className="disc away" title={`${people.length - shown} more`}>+{people.length - shown}</span>}
    </div>
  );
}

/** The phone's bar at the foot: what plays, and the way into the player. */
function Dock({ onOpen }: { onOpen: () => void }) {
  const jb = useJukebox();
  const { state, connected, resetting } = jb;
  const track = state.currentTrack;
  const song = track ? jb.songOf(track) : null;
  const live = !!track && !state.isPaused && connected && !resetting;
  const done = useProgress();
  const waiting = state.queue?.length ?? 0;
  return (
    <section className={"dock" + (live ? " live" : "")} aria-label="Now playing" data-drop>
      {song && <div className="thread" aria-hidden="true"><i style={{ width: `${done * 100}%` }} /></div>}
      <button type="button" className="up" data-open-player aria-label="Open the player and the queue" onClick={onOpen}>
        {song ? <Disc song={song} size={46} /> : <Disc3 aria-hidden="true" size={40} />}
        <span className="cut">
          <span className="song cut">{!connected ? "The bot is disconnected" : song ? song.title : "Nothing is playing"}</span>
          <span className="artist cut">
            {song && !live && connected ? "Paused, " : ""}
            {connected ? `${many(waiting, "song")} up next` : "Use j!play in Discord"}
          </span>
        </span>
      </button>
      <button type="button" className="play" aria-label={live ? "Pause" : "Play"} title={live ? "Pause" : "Play"}
        disabled={!connected || resetting || (!track && !waiting)} onClick={jb.toggle}>
        <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          {live ? (
            <><rect x="6" y="4" width="4.5" height="16" rx="1" /><rect x="13.5" y="4" width="4.5" height="16" rx="1" /></>
          ) : (
            <path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5z" />
          )}
        </svg>
      </button>
      <button type="button" className="ico" aria-label="Skip" title="Skip" disabled={!connected || resetting || !track}
        onClick={jb.skip}>
        <SkipForward aria-hidden="true" size={24} />
      </button>
    </section>
  );
}

/** The whole dashboard: the player and queue on one side, the places on the other. */
export function Jukebox({ serverId, sessionCode, state, people, selfId, resetting, log, onReset, onEnd, onTurn, onNearTurn }: JukeboxProps) {
  const phone = useMedia("(max-width: 1000px)");
  const mid = useMedia("(max-width: 1240px)");
  const cols = mid ? 2 : 3;
  const [view, setView] = useState<Place>("songs");
  const [query, setQuery] = useState("");
  const [list, setList] = useState<string | null>(null);
  const [roomTab, setRoomTab] = useState<RoomTab>("here");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [spot, setSpot] = useState<Song | null>(null);
  const [sheet, setSheet] = useState(false);
  const [ending, setEnding] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  /** The playlist editor's say on being closed: true when it wants to stay. */
  const guard = useRef<((asked: boolean) => boolean) | null>(null);

  const go = (place: Place, to: GoTo = {}) => {
    setSheet(false);
    setView(place);
    if (to.tab) setRoomTab(to.tab);
    if (to.list) setList(to.list);
    if (to.song) {
      setQuery("");
      setSpot(to.song);
    }
  };
  const jb = useSession({ serverId, sessionCode, state, resetting, log, go, edit: setDraft });
  const build = useAiBuild(serverId, view === "playlists" && list === "build");

  // The build is said to be ready wherever one is, unless one is watching it.
  const [told, setTold] = useState("");
  const finished = build && build.status === "done" ? build.id : "";
  const say = useRef(jb.say);
  useEffect(() => {
    say.current = jb.say;
  });
  useEffect(() => {
    if (!finished || finished === told) return;
    setTold(finished);
    if (view === "playlists" && list === "build") return;
    say.current(`${build?.name || build?.title || "The playlist"} is ready, with ${many(build?.picked.length ?? 0, "song")}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finished]);

  // The dashboard is one screen: the page behind it does not scroll.
  useEffect(() => {
    document.documentElement.classList.add("jb-open");
    return () => document.documentElement.classList.remove("jb-open");
  }, []);

  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.ctrlKey || e.metaKey || e.altKey || typing(e) || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      field.current?.focus();
    };
    window.addEventListener("keydown", keys);
    return () => window.removeEventListener("keydown", keys);
  }, []);

  const open = (place: Place) => {
    setView(place);
    if (place === "playlists" && view === place) setList(null);
    if (place !== "map") setSpot(null);
    if (place !== "map" && place !== "songs") setQuery("");
  };
  const count = build && (
    <span className="count">
      {build.status === "done" ? "Ready" : isFinished(build) ? "Stopped"
        : phone ? `${build.picked.length}/${build.requestedCount}` : `${build.picked.length} of ${build.requestedCount}`}
    </span>
  );
  const onMap = view === "map";
  const search = (
    <div className="field">
      <Search aria-hidden="true" size={18} />
      <input ref={field} type="search" enterKeyHint="search" autoComplete="off" maxLength={500}
        aria-label={onMap ? "Search the map" : "Search songs or paste a link"} aria-keyshortcuts="/"
        placeholder={onMap ? "Mood, genre or artist" : "Search or paste a link"} value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          if (view !== "songs" && view !== "map") setView("songs");
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === "ArrowDown") {
            e.preventDefault();
            if (phone) e.currentTarget.blur();
            else document.querySelector<HTMLElement>(".jb .page, .jb .few button")?.focus();
          }
          if (e.key === "Escape") setQuery("");
        }} />
      {query && (
        <button type="button" className="ico" aria-label="Clear the search" title="Clear the search"
          onClick={() => {
            setQuery("");
            field.current?.focus();
          }}>
          <X aria-hidden="true" size={18} />
        </button>
      )}
      {!phone && !query && <kbd className="slashkey" title="Press / to search" aria-hidden="true">/</kbd>}
    </div>
  );
  const place =
    view === "songs" ? <Songs query={query} setQuery={setQuery} phone={phone} cols={cols} />
    : view === "playlists" ? <Playlists phone={phone} cols={cols} open={list} setOpen={setList} build={build} />
    : view === "map" ? <MapPlace key={String(phone)} query={query} setQuery={setQuery} start={spot} phone={phone} />
    : <Room tab={roomTab} setTab={setRoomTab} people={people} selfId={selfId} onReset={onReset} onEnd={() => setEnding(true)} />;

  const closeDraft = () => {
    // A press on Escape has already shut the dialog; the editor may want it back.
    const box = document.querySelector<HTMLDialogElement>(".jb dialog.wide");
    const shut = !box?.open;
    if (guard.current?.(!shut)) {
      if (shut && typeof box?.showModal === "function") box.showModal();
      return;
    }
    setDraft(null);
  };
  const boxes = (
    <>
      <Dialog open={!!draft} onClose={closeDraft} className="box wide" label="Playlist">
        {draft && <PlaylistEdit draft={draft} guard={guard} close={() => setDraft(null)} />}
      </Dialog>
      <Dialog open={ending} onClose={() => setEnding(false)} className="box" label="End the session">
        <div className="boxin">
          <h2>End the session for everyone?</h2>
          <p>
            The music stops and the bot leaves {state.voiceChannelName || "the voice channel"}. The queue is not kept.
          </p>
          <footer>
            <button type="button" className="btn" autoFocus onClick={() => setEnding(false)}>Keep playing</button>
            <button type="button" className="btn end"
              onClick={() => {
                setEnding(false);
                onEnd();
              }}>
              End the session
            </button>
          </footer>
        </div>
      </Dialog>
    </>
  );
  // The name over the door comes first; a long one leaves room for fewer people.
  const roomy = Math.max(state.serverName?.trim().length ?? 0, state.voiceChannelName?.trim().length ?? 0) <= 8;
  const faces = !phone && !mid && roomy ? 4 : 2;
  const marquee = (
    <header className="marquee">
      <Link to="/" className="logo" aria-label="Jacky Music home page" title="Jacky Music home page">
        <img src="/favicon.svg" alt="" width={36} height={36} />
      </Link>
      <Sign server={state.serverName} channel={state.voiceChannelName} onNearTurn={onNearTurn}
        onTurn={() => void onTurn().catch(() => jb.say("The original design could not be loaded. Refresh the page and try again."))} />
      <Crowd people={people} selfId={selfId} max={faces} />
    </header>
  );

  return (
    <JukeboxContext.Provider value={jb}>
      {phone ? (
        <div className="phone">
          {marquee}
          <div className="find">{search}<Listen build={build} /></div>
          <main className="place">{place}</main>
          <Toast />
          <Dock onOpen={() => setSheet(true)} />
          <nav className="foot-tabs" aria-label="Places">
            {PLACES.map(([v, text, Icon]) => (
              <button type="button" key={v} data-view={v} aria-current={view === v ? "page" : undefined} onClick={() => open(v)}>
                <Icon aria-hidden="true" size={20} />
                {text}
                {v === "playlists" && count}
              </button>
            ))}
          </nav>
          <Dialog open={sheet} onClose={() => setSheet(false)} className="sheet" label="Player and queue">
            <div className="sheetin">
              <button type="button" className="down" onClick={() => setSheet(false)}>
                <ChevronDown aria-hidden="true" size={20} />Close player
              </button>
              <Well />
              <Before />
              <Queue />
              <Toast />
            </div>
          </Dialog>
          {boxes}
        </div>
      ) : (
        <div className="app">
          <aside className="side">
            {marquee}
            <Well />
            <Before />
            <Queue />
            <Toast />
          </aside>
          <main className="place">
            <div className="top">
              <nav className="tabs" aria-label="Places">
                {PLACES.map(([v, text]) => (
                  <button type="button" className="tab" key={v} data-view={v} aria-current={view === v ? "page" : undefined}
                    onClick={() => open(v)}>
                    {text}
                    {v === "playlists" && count}
                  </button>
                ))}
              </nav>
              {search}
              <Listen build={build} />
            </div>
            {place}
          </main>
          {boxes}
        </div>
      )}
    </JukeboxContext.Provider>
  );
}
