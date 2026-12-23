import { useEffect, useState, type ReactNode } from "react";
import { deleteDoc, doc, updateDoc } from "firebase/firestore";
import { Check, Info, Mic, Plus, RotateCcw, Terminal, Trash2, X } from "lucide-react";
import { db } from "../../firebase";
import { ago, cap, many } from "../../lib/jukebox";
import {
  PROBLEMS, deleteCommands, fetchCommands, type MemberAccess, type MemberProblem,
} from "../../lib/memberAccess";
import type { CommandHistoryEntry, MusicHistoryEntry } from "../../types";
import type { LogEntry } from "../../hooks/useActivityToasts";
import { Disc } from "./Disc";
import { drop } from "./feel";
import { Dialog, Menu } from "./kit";
import { Members } from "./Members";
import { colourOf, songItems } from "./parts";
import { millisOf, useJukebox, useNow, whoOf } from "./session";

// The bot answers from memory unless a command was run since.
const REFRESH_MS = 10_000;

type Kind = "all" | "songs" | "commands" | "notes";
const KINDS: [Kind, string][] = [
  ["all", "Everything"], ["songs", "Songs"], ["commands", "Commands"], ["notes", "Notes"],
];

type Event =
  | { key: string; at: number; song: MusicHistoryEntry }
  | { key: string; at: number; command: CommandHistoryEntry }
  | { key: string; at: number; note: LogEntry };

/** What the bot can be asked to do again. */
const AGAIN = new Set(["play", "skip", "pause", "resume", "loop", "volume"]);

const typed = ({ command, args }: CommandHistoryEntry) => `j!${command}${args ? ` ${args}` : ""}`;
const heardOr = (c: CommandHistoryEntry) => (c.source === "voice" && c.transcript ? `“${c.transcript}”` : typed(c));

const FROM: Record<string, string> = {
  voice: "out loud", web: "from the dashboard", dashboard: "from the dashboard", streamdeck: "from the Stream Deck",
};

/** The commands, as the bot tells them to a member; asked for again every few seconds. */
function useCommands(access: MemberAccess | null) {
  const { url, serverId, token } = access ?? { url: "", serverId: "", token: "" };
  // The sign-in goes with the answer, so that none outlives it.
  const [state, setState] = useState<{
    token: string; commands?: CommandHistoryEntry[]; problem: MemberProblem | null;
  }>({ token: "", problem: null });
  // Bumped after deleting: ask again now rather than at the next turn.
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (!token) return;
    const abort = new AbortController();
    const load = async () => {
      if (document.hidden) return;
      const answer = await fetchCommands({ url, serverId, token }, abort.signal);
      if (abort.signal.aborted) return;
      setState((old) => {
        if ("commands" in answer) return { token, commands: answer.commands, problem: null };
        // Someone who has left the server stops seeing what was there, too.
        const keep = answer.problem !== "not-a-member" && old.token === token;
        return { token, commands: keep ? old.commands : undefined, problem: answer.problem };
      });
    };
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      abort.abort();
      clearInterval(timer);
    };
  }, [url, serverId, token, asked]);
  const mine = !!token && state.token === token;
  return {
    commands: mine ? state.commands : undefined,
    problem: mine ? state.problem : null,
    reload: () => setAsked((n) => n + 1),
  };
}

/** Something to forget for good, waiting for a yes. */
interface Forget {
  title: string;
  text: string;
  songs: string[];
  commands: string[] | "all";
}

const FOR_GOOD = "This cannot be undone.";
const UNCOUNTED = "Its plays stop counting for the room's taste.";

/** The songs, the commands and the notes, newest first. */
export function RoomHappened() {
  const jb = useJukebox();
  const { serverId, recent, log, access, me, say } = jb;
  const { commands, problem, reload } = useCommands(access);
  const now = useNow(30_000);
  const [kind, setKind] = useState<Kind>("all");
  const [picked, setPicked] = useState<string[] | null>(null);
  const [asking, setAsking] = useState<Forget | null>(null);
  const [busy, setBusy] = useState(false);

  // The bot has answered, so whoever asks is a member: the notes are theirs too.
  const member = commands !== undefined;
  const all = ([
    ...recent.map((song) => ({ key: `s${song.id}`, at: millisOf(song.addedAt), song })),
    ...(commands ?? []).map((command) => ({ key: `c${command.id}`, at: command.timestamp, command })),
    ...(member ? log : []).map((note) => ({ key: `n${note.id}`, at: note.timestamp.getTime(), note })),
  ] satisfies Event[]).sort((a, b) => b.at - a.at) as Event[];
  const shown = all.filter((e) =>
    (kind === "all" || ("song" in e ? "songs" : "command" in e ? "commands" : "notes") === kind) &&
    !(picked && "note" in e));
  // What was deleted elsewhere meanwhile is not chosen any more.
  const chosen = shown.filter((e) => picked?.includes(e.key));

  const flip = (key: string) =>
    setPicked((p) => p && (p.includes(key) ? p.filter((k) => k !== key) : [...p, key]));

  const forget = async ({ songs, commands: which }: Forget) => {
    setBusy(true);
    let wrong = "";
    if (which.length && access) {
      const trouble = await deleteCommands(access, which);
      if (trouble) wrong = PROBLEMS[trouble];
      reload();
    }
    try {
      await Promise.all(songs.map((id) => deleteDoc(doc(db, "servers", serverId, "musicHistory", id))));
    } catch (e) {
      console.warn("RoomHappened: songs not deleted", e);
      wrong ||= "That could not be deleted. Check your connection and try again.";
    }
    setBusy(false);
    setAsking(null);
    setPicked(null);
    say(wrong || (which === "all" ? "Command history cleared" : `Forgot ${counted(songs.length, which.length)}`));
  };

  const askSongs = (song: MusicHistoryEntry) => setAsking({
    title: `Forget ${song.title}?`, text: `${UNCOUNTED} ${FOR_GOOD}`, songs: [song.id], commands: [],
  });
  const askCommand = (command: CommandHistoryEntry) => setAsking({
    title: "Forget this command?", text: `${heardOr(command)} goes from the history for everyone. ${FOR_GOOD}`,
    songs: [], commands: [command.id],
  });
  const askChosen = () => {
    const songs = chosen.flatMap((e) => ("song" in e ? [e.song.id] : []));
    const which = chosen.flatMap((e) => ("command" in e ? [e.command.id] : []));
    setAsking({
      title: `Forget ${counted(songs.length, which.length)}?`,
      text: `${songs.length ? `${songs.length === 1 ? UNCOUNTED : "Their plays stop counting for the room's taste."} ` : ""}${FOR_GOOD}`,
      songs, commands: which,
    });
  };

  const again = async (command: CommandHistoryEntry) => {
    try {
      await updateDoc(doc(db, "servers", serverId), {
        retriggerCommand: {
          command: command.command, args: command.args, triggeredAt: new Date().toISOString(),
        },
      });
      say(`Asked the bot to run ${typed(command)} again`);
    } catch (e) {
      console.warn("RoomHappened: command not run again", e);
      say("The request could not be sent. Check your connection and try again.");
    }
  };

  const row = (e: Event): ReactNode => {
    const name = "song" in e ? e.song.title : "command" in e ? heardOr(e.command) : "";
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
                  "-", { icon: Trash2, text: "Forget this", apart: true, run: () => askSongs(e.song) },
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
                onClick={() => askCommand(c)}>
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
            <button type="button" className="btn" disabled={!chosen.length} onClick={askChosen}>Forget</button>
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
                { icon: Trash2, text: "Clear all commands", apart: true, off: !commands?.length, run: () => setAsking({
                  title: "Clear all commands?",
                  text: `The command history of this server is emptied for everyone. ${FOR_GOOD}`,
                  songs: [], commands: "all",
                }) },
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
              <button type="button" className="btn end" disabled={busy} onClick={() => void forget(asking)}>
                {asking.commands === "all" ? "Clear all" : "Forget"}
              </button>
            </footer>
          </div>
        )}
      </Dialog>
    </>
  );
}

const counted = (songs: number, commands: number) =>
  [songs && many(songs, "song"), commands && many(commands, "command")].filter(Boolean).join(" and ");
