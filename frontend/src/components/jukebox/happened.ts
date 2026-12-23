import { useEffect, useState } from "react";
import { deleteDoc, doc, updateDoc } from "firebase/firestore";
import { db } from "../../firebase";
import type { LogEntry } from "../../hooks/useActivityToasts";
import { many } from "../../lib/jukebox";
import {
  PROBLEMS, deleteCommands, fetchCommands, type MemberAccess, type MemberProblem,
} from "../../lib/memberAccess";
import type { CommandHistoryEntry, MusicHistoryEntry } from "../../types";
import { millisOf, useJukebox } from "./session";

// The bot answers from memory unless a command was run since.
const REFRESH_MS = 10_000;

/** One thing that happened: a song was played, a command run, or a note taken. */
export type Happening =
  | { key: string; at: number; song: MusicHistoryEntry }
  | { key: string; at: number; command: CommandHistoryEntry }
  | { key: string; at: number; note: LogEntry };

export const kindOf = (e: Happening) => ("song" in e ? "songs" : "command" in e ? "commands" : "notes");

/** What the bot can be asked to do again. */
export const AGAIN = new Set(["play", "skip", "pause", "resume", "loop", "volume"]);

export const typed = ({ command, args }: CommandHistoryEntry) => `j!${command}${args ? ` ${args}` : ""}`;
const heardOr = (c: CommandHistoryEntry) => (c.source === "voice" && c.transcript ? `“${c.transcript}”` : typed(c));
export const nameOf = (e: Happening) =>
  "song" in e ? e.song.title : "command" in e ? heardOr(e.command) : e.note.message;

export const FROM: Record<string, string> = {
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
export interface Forget {
  title: string;
  text: string;
  songs: string[];
  commands: string[] | "all";
}

const FOR_GOOD = "This cannot be undone.";
const counted = (songs: number, commands: number) =>
  [songs && many(songs, "song"), commands && many(commands, "command")].filter(Boolean).join(" and ");

export const FORGET_ALL_COMMANDS: Forget = {
  title: "Clear all commands?",
  text: `The command history of this server is emptied for everyone. ${FOR_GOOD}`,
  songs: [], commands: "all",
};

/** The question to ask before these are forgotten. */
export function askToForget(events: Happening[]): Forget {
  const songs = events.flatMap((e) => ("song" in e ? [e.song.id] : []));
  const commands = events.flatMap((e) => ("command" in e ? [e.command.id] : []));
  const [one] = events;
  const alone = events.length === 1;
  return {
    songs, commands,
    title: alone && "song" in one ? `Forget ${one.song.title}?` : alone ? "Forget this command?"
      : `Forget ${counted(songs.length, commands.length)}?`,
    text: [
      alone && "command" in one && `${nameOf(one)} goes from the history for everyone.`,
      songs.length > 0 && `${songs.length === 1 ? "Its" : "Their"} plays stop counting for the room's taste.`,
      FOR_GOOD,
    ].filter(Boolean).join(" "),
  };
}

/** The songs, the commands and the notes, newest first, and what can be done with them. */
export function useHappened() {
  const { serverId, recent, log, access, say } = useJukebox();
  const { commands, problem, reload } = useCommands(access);
  const [busy, setBusy] = useState(false);

  // The bot has answered, so whoever asks is a member: the notes are theirs too.
  const member = commands !== undefined;
  const events = ([
    ...recent.map((song) => ({ key: `s${song.id}`, at: millisOf(song.addedAt), song })),
    ...(commands ?? []).map((command) => ({ key: `c${command.id}`, at: command.timestamp, command })),
    ...(member ? log : []).map((note) => ({ key: `n${note.id}`, at: note.timestamp.getTime(), note })),
  ] satisfies Happening[]).sort((a, b) => b.at - a.at) as Happening[];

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
      console.warn("useHappened: songs not deleted", e);
      wrong ||= "That could not be deleted. Check your connection and try again.";
    }
    setBusy(false);
    say(wrong || (which === "all" ? "Command history cleared" : `Forgot ${counted(songs.length, which.length)}`));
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
      console.warn("useHappened: command not run again", e);
      say("The request could not be sent. Check your connection and try again.");
    }
  };
  return { events, commands, problem, member, busy, forget, again };
}
