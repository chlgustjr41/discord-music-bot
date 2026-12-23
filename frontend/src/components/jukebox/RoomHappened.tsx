import { useState, type ReactNode } from "react";
import { Check, Info, Mic, Plus, RotateCcw, Terminal, Trash2, X } from "lucide-react";
import { ago, cap, many } from "../../lib/jukebox";
import { PROBLEMS } from "../../lib/memberAccess";
import { Disc } from "./Disc";
import { drop } from "./feel";
import {
  AGAIN, FORGET_ALL_COMMANDS, FROM, askToForget, kindOf, nameOf, typed, useHappened, type Forget, type Happening,
} from "./happened";
import { Dialog, Menu } from "./kit";
import { Members } from "./Members";
import { colourOf, songItems } from "./parts";
import { useJukebox, useNow, whoOf } from "./session";

type Kind = "all" | "songs" | "commands" | "notes";
const KINDS: [Kind, string][] = [
  ["all", "Everything"], ["songs", "Songs"], ["commands", "Commands"], ["notes", "Notes"],
];

/** The songs, the commands and the notes, newest first. */
export function RoomHappened() {
  const jb = useJukebox();
  const { recent, access, me } = jb;
  const { events: all, commands, problem, member, busy, forget, again } = useHappened();
  const now = useNow(30_000);
  const [kind, setKind] = useState<Kind>("all");
  const [picked, setPicked] = useState<string[] | null>(null);
  const [asking, setAsking] = useState<Forget | null>(null);

  const shown = all.filter((e) =>
    (kind === "all" || kindOf(e) === kind) &&
    !(picked && "note" in e));
  // What was deleted elsewhere meanwhile is not chosen any more.
  const chosen = shown.filter((e) => picked?.includes(e.key));

  const flip = (key: string) =>
    setPicked((p) => p && (p.includes(key) ? p.filter((k) => k !== key) : [...p, key]));

  const ask = (events: Happening[]) => setAsking(askToForget(events));
  const yes = async (what: Forget) => {
    await forget(what);
    setAsking(null);
    setPicked(null);
  };

  const row = (e: Happening): ReactNode => {
    const name = nameOf(e);
    const on = !!picked?.includes(e.key);
    const box = picked && (
      <input type="checkbox" aria-label={`Choose ${name}`} checked={on}
        onClick={(v) => v.stopPropagation()} onChange={() => flip(e.key)} />
    );
    const when = <time>{e.at ? cap(ago(e.at, now)) : ""}</time>;
    const place = picked
      ? { className: "event picking" + (on ? " picked" : ""), onClick: () => flip(e.key) }
      : { className: "event" };

    if ("song" in e) {
      const song = jb.songOf(e.song);
      return (
        <li key={e.key} {...place}>
          {when}
          {box || <Disc song={song} size={32} />}
          <div className="cut">
            <span className="song">{e.song.title}</span>{" "}
            <span className="quietly">
              {e.song.artist}
              <span className="wide">
                {e.song.artist && ". "}{whoOf(e.song.requestedBy, me)} asked, played {many(e.song.playCount || 1, "time")}
              </span>
            </span>
          </div>
          {picked ? <span /> : (
            <span className="acts">
              <button type="button" className="ico" aria-label={`Add ${song.title} to the queue`} title="Add to queue"
                onClick={(v) => {
                  drop(v.currentTarget, colourOf(song));
                  jb.add(song);
                }}>
                <Plus aria-hidden="true" size={20} />
              </button>
              <Menu label={`More for ${song.title}`}
                items={songItems(jb, song, [
                  "-", { icon: Trash2, text: "Forget this", apart: true, run: () => ask([e]) },
                ]).slice(1)} />
            </span>
          )}
        </li>
      );
    }
    if ("command" in e) {
      const c = e.command;
      const who = whoOf(c.user, me);
      const Icon = c.source === "voice" ? Mic : Terminal;
      return (
        <li key={e.key} {...place}>
          {when}
          {box || <Icon aria-hidden="true" size={20} />}
          <div className="cut">
            <strong>{name}</strong>{" "}
            <span className="quietly">
              {/* A name that is the device's own says it all: "Stream Deck". */}
              {who === "Stream Deck" ? "from the Stream Deck" : `${who}, ${FROM[c.source ?? ""] ?? "from Discord"}`}
              {c.source === "voice" && c.transcript && <span className="wide">, heard as {typed(c)}</span>}
              {c.callCount > 1 && `, ${many(c.callCount, "time")}`}
            </span>
          </div>
          {picked ? <span /> : (
            <span className="acts">
              {AGAIN.has(c.command) && (
                <button type="button" className="ico" aria-label={`Run ${typed(c)} again`} title="Run again"
                  onClick={() => void again(c)}>
                  <RotateCcw aria-hidden="true" size={20} />
                </button>
              )}
              <button type="button" className="ico" aria-label={`Forget ${name}`} title="Forget this"
                onClick={() => ask([e])}>
                <X aria-hidden="true" size={20} />
              </button>
            </span>
          )}
        </li>
      );
    }
    return (
      <li key={e.key} className="event">
        {when}
        <Info aria-hidden="true" size={18} style={{ color: "var(--soft)" }} />
        <div className="cut" title={e.note.message}>{e.note.message}</div>
        <span />
      </li>
    );
  };

  const closed = kind === "commands" || kind === "notes";
  const list = (
    <>
      {/* Said once: a first answer that failed, or a later one while the old rows stay. */}
      {access && problem && kind !== "songs" && <p className="soft" role="status">{PROBLEMS[problem]}</p>}
      {access && !member && !problem && closed && <p className="soft" role="status">Asking the bot…</p>}
      {shown.length > 0 && <ul>{shown.map(row)}</ul>}
      {!shown.length && (!closed || member) && (
        <div className="empty" style={{ padding: "16px 0" }}>
          <h3>Nothing here yet</h3>
          <p>
            {kind === "notes" ? "What people do is noted here while this page is open."
              : kind === "commands" ? "Commands show up as they are used."
                : kind === "songs" ? "Songs show up as they are played."
                  : "Songs, commands and notes show up as they happen."}
          </p>
        </div>
      )}
    </>
  );

  return (
    <>
      <div className="racks tools-row">
        {picked ? (
          <>
            <strong role="status">{chosen.length} chosen</strong>
            <button type="button" className="btn plain push"
              onClick={() => setPicked(chosen.length === shown.length ? [] : shown.map((e) => e.key))}>
              {chosen.length === shown.length && shown.length ? "Choose none" : "Choose all"}
            </button>
            <button type="button" className="btn" disabled={!chosen.length} onClick={() => ask(chosen)}>Forget</button>
            <button type="button" className="btn plain" onClick={() => setPicked(null)}>Done</button>
          </>
        ) : (
          <>
            {KINDS.map(([id, text]) => (
              <button key={id} type="button" className="rack" aria-pressed={kind === id} onClick={() => setKind(id)}>
                {text}
              </button>
            ))}
            <span className="push" />
            <Menu label="More for what happened"
              items={[
                { icon: Check, text: "Choose several", off: !recent.length && !commands?.length, run: () => {
                  setKind("all");
                  setPicked([]);
                } },
                "-",
                { icon: Trash2, text: "Clear all commands", apart: true, off: !commands?.length, run: () => setAsking(FORGET_ALL_COMMANDS) },
              ]} />
          </>
        )}
      </div>
      {closed ? <Members what="the commands and the notes">{() => list}</Members> : list}
      <Dialog open={!!asking} onClose={() => setAsking(null)} className="box" label="Forget for good">
        {asking && (
          <div className="boxin">
            <h2>{asking.title}</h2>
            <p>{asking.text}</p>
            <footer>
              <button type="button" className="btn" autoFocus onClick={() => setAsking(null)}>Keep</button>
              <button type="button" className="btn end" disabled={busy} onClick={() => void yes(asking)}>
                {asking.commands === "all" ? "Clear all" : "Forget"}
              </button>
            </footer>
          </div>
        )}
      </Dialog>
    </>
  );
}
