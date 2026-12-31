import { useState } from "react";
import { ChevronDown, Ellipsis, MessageSquare, Mic, Plus, RefreshCw, SquareCheck, Terminal, Trash2, X } from "lucide-react";
import { ago, many } from "../../lib/jukebox";
import { PROBLEMS } from "../../lib/memberAccess";
import {
  AGAIN, FORGET_ALL_COMMANDS, FROM, askToForget, kindOf, nameOf, typed, useHappened, type Forget, type Happening,
} from "../jukebox/happened";
import { Dialog } from "../jukebox/kit";
import { useJukebox, useNow } from "../jukebox/session";
import { useSide } from "./context";
import { Button, Chips, IconButton, Nothing, Picture } from "./kit";
import { Members } from "./Members";
import { openMenu } from "./menus";
import { songMenu } from "./songMenus";
import { useShared } from "./together";
import { cx, whose } from "./tools";
import { Who } from "./Who";

type Kind = "all" | "songs" | "commands" | "notes";
const KINDS: { id: Kind; text: string }[] = [
  { id: "all", text: "Everything" }, { id: "songs", text: "Songs" }, { id: "commands", text: "Commands" }, { id: "notes", text: "Notes" },
];
const EMPTY: Record<Kind, string> = {
  all: "Songs, commands and notes show up as they happen.", songs: "Songs show up as they are played.",
  commands: "Commands show up as they are used.", notes: "What people do is noted here while this page is open.",
};
const PAGE = 40;

/** The songs, the commands and the notes, newest first. */
export function Happened() {
  const { access, recent } = useJukebox();
  const { events, commands, problem, member, busy, forget, again } = useHappened();
  const now = useNow(30_000);
  const [kind, setKind] = useShared<Kind>("happened", KINDS.map((k) => k.id));
  const [most, setMost] = useState(PAGE);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [asking, setAsking] = useState<Forget | null>(null);

  const fitting = events.filter((e) => (kind === "all" || kindOf(e) === kind) && !(picked && "note" in e));
  const shown = fitting.slice(0, most);
  // What was forgotten elsewhere meanwhile is not chosen any more.
  const chosen = fitting.filter((e) => picked?.has(e.key));
  const flip = (key: string) => {
    const next = new Set(picked);
    if (!next.delete(key)) next.add(key);
    setPicked(next);
  };
  const closed = kind === "commands" || kind === "notes";
  const list = (
    <>
      {access && problem && kind !== "songs" && <p className="hint" role="status">{PROBLEMS[problem]}</p>}
      {access && !member && !problem && closed && <p className="hint big" role="status">Asking the bot…</p>}
      {shown.length > 0 && (
        <ul className={cx("rows events", picked && "choosing")}>
          {shown.map((e) => (
            <Event key={e.key} event={e} now={now} chosen={picked && picked.has(e.key)} flip={() => flip(e.key)}
              forget={() => setAsking(askToForget([e]))} again={again} />
          ))}
        </ul>
      )}
      {fitting.length > most && (
        <div className="line-up after"><Button icon={ChevronDown} onClick={() => setMost(most + PAGE)}>Show more</Button></div>
      )}
      {!shown.length && (!closed || member) && <Nothing title="Nothing here yet"><p>{EMPTY[kind]}</p></Nothing>}
    </>
  );
  return (
    <>
      {picked ? (
        <div className="picking" role="group" aria-label="Chosen rows">
          <b role="status">{chosen.length} chosen</b>
          {chosen.length < fitting.length && (
            <Button kind="quiet" onClick={() => setPicked(new Set(fitting.map((e) => e.key)))}>Choose all</Button>
          )}
          <span className="gap" />
          <Button icon={Trash2} kind="danger" disabled={!chosen.length} onClick={() => setAsking(askToForget(chosen))}>Forget</Button>
          <Button kind="strong" onClick={() => setPicked(null)}>Done</Button>
        </div>
      ) : (
        <div className="with-more">
          <Chips label="What to show" value={kind} options={KINDS}
            set={(next) => {
              setKind(next);
              setMost(PAGE);
            }} />
          <IconButton icon={Ellipsis} tip="More"
            onClick={(e) => openMenu(e.currentTarget, {
              label: "More for what happened",
              items: [
                {
                  icon: SquareCheck, text: "Choose several", off: !recent.length && !commands?.length,
                  run: () => {
                    setKind("all");
                    setPicked(new Set());
                  },
                },
                "-",
                { icon: Trash2, kind: "danger", text: "Clear all commands", off: !commands?.length, run: () => setAsking(FORGET_ALL_COMMANDS) },
              ],
            })} />
        </div>
      )}
      {closed ? <Members what={kind === "notes" ? "The list of notes" : "The list of commands"}>{() => list}</Members> : list}
      <Dialog open={!!asking} onClose={() => setAsking(null)} label="Forget for good" className="box small">
        {asking && (
          <>
            <h2>{asking.title}</h2>
            <p>{asking.text}</p>
            <div className="line-up">
              <Button autoFocus onClick={() => setAsking(null)}>Keep</Button>
              <Button kind="danger" icon={Trash2} disabled={busy}
                onClick={() => void forget(asking).then(() => {
                  setAsking(null);
                  setPicked(null);
                })}>
                {asking.commands === "all" ? "Clear all" : "Forget"}
              </Button>
            </div>
          </>
        )}
      </Dialog>
    </>
  );
}

function Event({ event: e, now, chosen, flip, forget, again }: {
  event: Happening;
  now: number;
  /** Null when rows are not being chosen. */
  chosen: boolean | null;
  flip: () => void;
  forget: () => void;
  again: ReturnType<typeof useHappened>["again"];
}) {
  const jb = useJukebox();
  const side = useSide();
  const name = nameOf(e);
  const picking = chosen !== null;
  const when = e.at ? ago(e.at, now) : "";
  const place = {
    className: chosen ? "picked" : undefined,
    onClick: picking ? flip : undefined,
  };
  const box = picking && (
    <input type="checkbox" aria-label={`Choose ${name}`} checked={chosen} onClick={(v) => v.stopPropagation()} onChange={flip} />
  );
  const cross = <IconButton icon={X} tip="Forget this" aria-label={`Forget ${name}`} onClick={forget} />;
  if ("song" in e) {
    const song = jb.songOf(e.song);
    return (
      <li {...place} onContextMenu={(v) => !picking && openMenu(v, songMenu(side, jb, song, [
        { icon: Trash2, kind: "danger", text: "Forget that it was played", run: forget },
      ]))}>
        {box}
        <Picture song={song} />
        <span>
          <b>{song.title}</b>
          <span>
            Added by <Who name={e.song.requestedBy} /> {when}
            {(e.song.playCount || 1) > 1 && <em>, played {many(e.song.playCount, "time")}</em>}
          </span>
        </span>
        {!picking && (
          <>
            <IconButton icon={Plus} size={30} tip="Add it again" aria-label={`Add ${song.title} to the queue`} disabled={!song.url} onClick={() => jb.add(song)} />
            {cross}
          </>
        )}
      </li>
    );
  }
  if ("command" in e) {
    const c = e.command;
    const spoken = c.source === "voice";
    const Icon = spoken ? Mic : Terminal;
    const who = whose(c.user, jb.me);
    return (
      <li {...place}>
        {box}
        <span className="sign-of"><Icon aria-hidden="true" size={26} /></span>
        <span>
          <b>{name}</b>
          <span>
            {/* A name that is the device's own says it all: "Stream Deck". */}
            {who === "Stream Deck" ? "From the Stream Deck" : <><Who name={c.user} /> {FROM[c.source ?? ""] ?? "from Discord"}</>}
            {spoken && c.transcript && `, heard as ${typed(c)}`}
            {c.callCount > 1 && `, ${many(c.callCount, "time")}`}{when && `, ${when}`}
          </span>
        </span>
        {!picking && (
          <>
            {AGAIN.has(c.command) && (
              <IconButton icon={RefreshCw} tip="Run it again" aria-label={`Run ${typed(c)} again`} onClick={() => void again(c)} />
            )}
            {cross}
          </>
        )}
      </li>
    );
  }
  return (
    <li>
      <span className="sign-of"><MessageSquare aria-hidden="true" size={26} /></span>
      <span><b>{name}</b><span>{when}</span></span>
    </li>
  );
}
