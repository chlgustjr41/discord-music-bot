import { useEffect, useRef, useState } from "react";
import { addDoc, collection, deleteDoc, doc, serverTimestamp, setDoc } from "firebase/firestore";
import { db } from "../../firebase";
import { useGrowKeywords } from "../../hooks/useCatalog";
import { checkKeyword, sinceTime } from "../../lib/catalog";
import { getIdentityName } from "../../lib/identity";
import { many } from "../../lib/jukebox";
import type { CatalogJob, CatalogJobName, CatalogStatus, GrowKeyword } from "../../types";
import { useJukebox, useNow } from "./session";

export const count = (n: number) => n.toLocaleString("en-US");
/** The shared texts are lists set with dots; here they read as a sentence. */
export const plain = (text: string) => text.replaceAll(" · ", ", ").replaceAll(" — ", ": ");
export const lower = (text: string) => (text ? text[0].toLowerCase() + text.slice(1) : text);

/** The words this server has the bot look for. */
/** `text`: where the word that is being typed is kept, when not here. */
export function useWords(status: CatalogStatus | null, text?: [string, (value: string) => void]) {
  const { serverId, say } = useJukebox();
  const words = useGrowKeywords(serverId, true);
  const own = useState("");
  const [typed, setTyped] = text ?? own;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const schedule = status?.schedule;
  const limit = schedule?.perServerLimit ?? 10;
  const full = words.length >= limit;

  const add = async () => {
    if (busy) return;
    const checked = full
      ? { error: `This server already has ${many(limit, "word")}. Take one off to add another.` }
      : checkKeyword(typed, words.map((w) => w.keyword));
    if ("error" in checked) {
      setError(checked.error);
      field.current?.focus();
      return;
    }
    setBusy(true);
    setError("");
    try {
      await addDoc(collection(db, "servers", serverId, "growKeywords"), {
        keyword: checked.keyword, addedBy: getIdentityName().slice(0, 128), addedAt: serverTimestamp(),
      });
      setTyped("");
      say(`The bot will look for ${checked.keyword}`);
    } catch (e) {
      console.warn("useWords: word not added", e);
      setError("The word could not be saved. Check your connection and try again.");
      field.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  const remove = async (word: GrowKeyword) => {
    const ref = doc(db, "servers", serverId, "growKeywords", word.id);
    try {
      await deleteDoc(ref);
      // Put back as a new word: when it was last searched is the bot's to say.
      say(`Stopped looking for ${word.keyword}`, () => setDoc(ref, {
        keyword: word.keyword, addedBy: word.addedBy ?? "", addedAt: serverTimestamp(),
      }));
      // The pressed button is gone with its row: keep the focus close by.
      field.current?.focus({ preventScroll: true });
    } catch (e) {
      console.warn("useWords: word not removed", e);
      say(`${word.keyword} could not be taken off. Try again.`);
    }
  };

  return {
    words, typed, error, busy, full, limit, field, add, remove,
    type: (text: string) => {
      setTyped(text);
      setError("");
    },
    /** Searches left today, for all servers. */
    left: schedule ? Math.max(0, schedule.dailySearches - schedule.searchesToday) : 0,
  };
}

// ── jobs ───────────────────────────────────────────────────────────────

/** How long the bot is given to pick a request up before it is said it didn't. */
const ANSWER_MS = 30_000;

export const JOBS: { name: CatalogJobName; label: string; does: string; off: string }[] = [
  {
    name: "grow-playlists",
    label: "Read the chart playlists",
    does: "Adds the songs that are new on them. Runs daily.",
    off: "No chart playlists are set up on this bot.",
  },
  {
    name: "grow-keywords",
    label: "Search for a word",
    does: "Looks for the word that has waited longest, from any server.",
    off: "Searches for words are switched off on this bot.",
  },
  {
    name: "find-links",
    label: "Find missing links",
    does: "Looks up songs known only by name. Runs every few minutes.",
    off: "Looking up links is switched off on this bot.",
  },
  {
    name: "describe",
    label: "Describe songs",
    does: "Fills in dates, genres, moods and languages, 25 songs at a time. Runs every few minutes.",
    off: "This bot has no model key to describe songs with.",
  },
];

/** One of the bot's jobs: how it is, and the way to run it now. */
export function useJob(name: CatalogJobName, job: CatalogJob, off: string) {
  const { serverId } = useJukebox();
  // The bot's state when the button was pressed; a different one is its answer.
  const [askedAt, setAskedAt] = useState<number | null>(null);
  const [problem, setProblem] = useState("");
  const now = useNow(10_000) / 1000;
  const asking = askedAt !== null && askedAt === job.at;
  const busy = asking || job.state === "queued" || job.state === "running";
  const resting = !busy && now < job.readyAt;
  const blocked = !job.available || busy || resting;

  useEffect(() => {
    if (!asking) return;
    const timer = setTimeout(() => {
      setAskedAt(null);
      setProblem("The bot has not answered. It may be offline; try again later.");
    }, ANSWER_MS);
    return () => clearTimeout(timer);
  }, [asking]);

  const run = async () => {
    if (blocked) return;
    setProblem("");
    setAskedAt(job.at);
    try {
      await setDoc(doc(db, "servers", serverId, "catalogRuns", name), { at: serverTimestamp() });
    } catch (e) {
      console.warn("useJob: run not requested", e);
      setAskedAt(null);
      setProblem("The request could not be sent. Check your connection and try again.");
    }
  };

  const text = !job.available ? off
    : asking ? "Asking the bot…"
      : job.state === "queued" ? "Waiting for the job running now to finish"
        : job.state === "running" ? "Running now…"
          : problem || job.text;
  const finished = !busy && !problem && (job.state === "done" || job.state === "failed");
  return {
    text, busy, resting, blocked, run,
    wrong: !busy && (!!problem || job.state === "failed"),
    /** When it last finished, in words. */
    since: finished && job.available ? sinceTime(job.at, now) : "",
  };
}
