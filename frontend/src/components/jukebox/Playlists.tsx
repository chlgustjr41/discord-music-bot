import type { CSSProperties, ReactNode } from "react";
import { ChevronLeft, Plus, SlidersHorizontal, Sparkles } from "lucide-react";
import { buildTitle, isFinished } from "../../lib/aiBuild";
import { VOICE_EFFORTS, VOICE_MODELS, safeVoiceUrl } from "../../lib/webVoice";
import type { AiBuild } from "../../types";
import { BuildView } from "./BuildView";
import { Disc } from "./Disc";
import { Menu } from "./kit";
import { madeBy, sizeOf, useMyRatings, usePlaylists, type Listed } from "./playlistData";
import { PlaylistOpen } from "./PlaylistOpen";
import { useJukebox } from "./session";
import { VoiceSettings } from "./VoiceSettings";
import { useVoiceChoices } from "./voiceChoices";

export interface PlaylistsProps {
  phone: boolean;
  cols: number;
  /** Which is open: `saved:<name>`, `ai:<name>`, `build` (the one being made), or none. */
  open: string | null;
  setOpen: (open: string | null) => void;
  /** The AI playlist being made now, if any. */
  build: AiBuild | null;
}

/** Place 2: the playlists. */
export function Playlists({ phone, cols, open, setOpen, build }: PlaylistsProps) {
  const jb = useJukebox();
  const { lists, loaded, failed } = usePlaylists(jb.serverId);
  const ratings = useMyRatings(jb.access);
  const back = () => setOpen(null);

  if (open === "build" && build) {
    const made = lists.find((l) => l.ai && l.name === build.name);
    return (
      <BuildView key={build.id} build={build} made={made} back={back} phone={phone} cols={cols}
        openMade={() => made && setOpen(made.id)} />
    );
  }
  const list = open && open !== "build" ? lists.find((l) => l.id === open) : undefined;
  if (list) {
    return <PlaylistOpen key={list.id} list={list} ratings={ratings} back={back} phone={phone} cols={cols} />;
  }
  if (open && open !== "build" && loaded) {
    return (
      <div className="panel">
        <div className="opened">
          <button type="button" className="ico" aria-label="Back to all playlists" title="Back to all playlists" onClick={back}>
            <ChevronLeft aria-hidden="true" size={20} />
          </button>
          <div><h2 className="cut">This playlist is gone</h2><p className="who">It was deleted, or it has another name now.</p></div>
        </div>
      </div>
    );
  }

  return (
    <div className="panel">
      <div className="placein pl-in">
        {build ? <BuildCard build={build} watch={() => setOpen("build")} /> : <Ask />}
        {failed && (
          <p role="alert" className="quietly pl-say">The playlists could not be loaded. Check your connection and reload the page.</p>
        )}
        <div className="lists" data-scroll={phone ? undefined : ""} style={phone ? undefined : { flex: 1, minHeight: 0 }}>
          {lists.map((l) => <Album key={l.id} list={l} open={() => setOpen(l.id)} />)}
          <button type="button" className="newlist" onClick={() => jb.edit({ title: "", tracks: [] })}>
            <Plus aria-hidden="true" size={24} />New playlist
          </button>
        </div>
      </div>
    </div>
  );
}

/** A coloured bar: how much of a playlist comes from each area of the map. */
function Mix({ tones }: { tones: number[] }) {
  const counts = new Map<number, number>();
  for (const tone of tones) counts.set(tone, (counts.get(tone) ?? 0) + 1);
  return (
    <span className="mix" aria-hidden="true">
      {[...counts].sort((a, b) => b[1] - a[1]).map(([tone, count]) => (
        <i key={tone} className={`r${tone < 0 ? "x" : tone}`} style={{ flex: count } as CSSProperties} />
      ))}
    </span>
  );
}

function Album({ list, open }: { list: Listed; open: () => void }) {
  const jb = useJukebox();
  const songs = list.tracks.map(jb.songOf);
  return (
    <article className="album">
      <Mix tones={songs.map((s) => s.tone)} />
      <button type="button" className="open" onClick={open}>
        <h3>{list.name}</h3>
        <span className="maker">{list.ai && <Sparkles aria-hidden="true" size={16} />}{madeBy(list, jb.me)}</span>
        <span className="maker">{sizeOf(list)}</span>
      </button>
      <div className="foot">
        <span className="fan">{songs.slice(0, 4).map((song, i) => <Disc key={i} song={song} size={40} />)}</span>
        <button type="button" className="btn add" aria-label={`Add all of ${list.name} to the queue`} title="Add all to queue"
          disabled={!songs.length} onClick={() => jb.addTracks(list.tracks, "end", list.name)}>
          <Plus aria-hidden="true" size={18} />Add all
        </button>
      </div>
    </article>
  );
}

/** How to get a playlist made. It is asked for aloud, so this only says so;
 *  a bot that cannot hear shows nothing. */
function Ask() {
  const { state } = useJukebox();
  const { model, effort } = useVoiceChoices(state.webVoiceModels);
  if (!safeVoiceUrl(state.webVoiceUrl)) return null;
  const name = (all: { code: string; label: string }[], code: string) => all.find((x) => x.code === code)?.label ?? "";
  const hard = name(VOICE_EFFORTS, effort);
  return (
    <Row side={
      <Menu label="AI settings" icon={SlidersHorizontal} cls="btn aiset" width={314}
        text={model ? `${name(VOICE_MODELS, model)}, ${hard.toLowerCase()}` : hard}>
        {() => (
          <div className="inside">
            <h3>AI settings</h3>
            <p>Used when you say what you want.</p>
            <VoiceSettings offered={state.webVoiceModels} />
          </div>
        )}
      </Menu>
    }>
      <h2 className="asked-for">Ask for a playlist</h2>
      <p className="soft">Press AI Listen and say “create a playlist of upbeat songs for cooking”, or “a playlist of our most played songs”.</p>
    </Row>
  );
}

/** The playlist being made, above the others. */
function BuildCard({ build, watch }: { build: AiBuild; watch: () => void }) {
  const picked = build.picked?.length ?? 0;
  const target = Math.max(build.requestedCount || 0, picked, 1);
  const name = build.name || buildTitle(build);
  const said = build.status === "done" ? `${name} is ready` : build.status === "failed" ? `${name} could not be made` : `Making ${name}`;
  return (
    <Row side={
      <button type="button" className="btn" onClick={watch}>
        {build.status === "done" ? "See it" : build.status === "failed" ? "See why" : "Watch"}
      </button>
    }>
      <h2 className="asked-for">{said}</h2>
      {build.status !== "failed" && (
        <div className={"bar" + (!isFinished(build) && !picked ? " pl-busy" : "")} role="progressbar" aria-label="Songs picked"
          aria-valuemin={0} aria-valuenow={picked} aria-valuemax={target}>
          <i style={{ width: `${build.status === "done" ? 100 : (picked / target) * 100}%` }} />
        </div>
      )}
    </Row>
  );
}

const Row = ({ side, children }: { side: ReactNode; children: ReactNode }) => (
  <div className="ask pl-ask"><div>{children}</div>{side}</div>
);
