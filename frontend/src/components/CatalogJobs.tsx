import { useEffect, useId, useState } from "react";
import { doc, serverTimestamp, setDoc } from "firebase/firestore";
import { db } from "../firebase";
import { useCatalogJobs } from "../hooks/useCatalog";
import { sinceTime } from "../lib/catalog";
import type { CatalogJob, CatalogJobName, CatalogStatus } from "../types";
import { Button } from "@/components/ui/button";
import { LoaderCircle, Play } from "lucide-react";

/** How long the bot is given to pick a request up before it is said it didn't. */
const ANSWER_MS = 30_000;

const JOBS: { name: CatalogJobName; label: string; does: string; off: string }[] = [
  {
    name: "grow-playlists",
    label: "Read chart playlists",
    does: "Reads the bot's chart playlists and adds the songs that are new on them. Runs daily.",
    off: "No chart playlists are set up on this bot.",
  },
  {
    name: "grow-keywords",
    label: "Search for a keyword",
    does: "Searches the web for the keyword that has waited longest, from any server.",
    off: "Keyword searches are switched off on this bot.",
  },
  {
    name: "find-links",
    label: "Find missing links",
    does: "Looks up songs known only by name on YouTube Music. Runs every few minutes.",
    off: "Looking up links is switched off on this bot.",
  },
  {
    name: "describe",
    label: "Describe songs",
    does: "Fills in release dates, genres, moods and languages, 25 songs at a time. Runs every few minutes.",
    off: "This bot has no model key to describe songs with.",
  },
];

interface Props {
  serverId: string;
  enabled: boolean;
  schedule: CatalogStatus["schedule"];
}

/** The catalog's background jobs, each with a button to run it once, now. */
export function CatalogJobs({ serverId, enabled, schedule }: Props) {
  const jobs = useCatalogJobs(enabled);
  const id = useId();
  if (!jobs) return null;
  const left = Math.max(0, schedule.dailySearches - schedule.searchesToday);
  return (
    <section aria-labelledby={`${id}-jobs`} className="space-y-2">
      <p id={`${id}-jobs`} className="font-medium">
        Growth jobs
      </p>
      <p className="text-muted-foreground">
        These run on their own. “Run now” runs one once, right away; after that it rests for a
        few minutes.
      </p>
      <ul aria-labelledby={`${id}-jobs`} className="space-y-1">
        {JOBS.map(({ name, label, does, off }) => {
          const job = jobs[name];
          return job ? (
            <JobRow
              key={name}
              serverId={serverId}
              name={name}
              label={label}
              does={
                name === "grow-keywords"
                  ? `${does} Uses one of the day's ${schedule.dailySearches} searches (${left} left).`
                  : does
              }
              off={off}
              job={job}
            />
          ) : null;
        })}
      </ul>
    </section>
  );
}

interface RowProps {
  serverId: string;
  name: CatalogJobName;
  label: string;
  does: string;
  off: string;
  job: CatalogJob;
}

function JobRow({ serverId, name, label, does, off, job }: RowProps) {
  // The bot's state when the button was pressed; a different one is its answer.
  const [askedAt, setAskedAt] = useState<number | null>(null);
  const [problem, setProblem] = useState("");
  const [now, setNow] = useState(() => Date.now() / 1000);
  const id = useId();

  const asking = askedAt !== null && askedAt === job.at;
  const busy = asking || job.state === "queued" || job.state === "running";
  const resting = !busy && now < job.readyAt;

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now() / 1000), 10_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!asking) return;
    const timer = setTimeout(() => {
      setAskedAt(null);
      setProblem("The bot has not answered. It may be offline; try again later.");
    }, ANSWER_MS);
    return () => clearTimeout(timer);
  }, [asking]);

  const run = async () => {
    if (busy || resting || !job.available) return;
    setProblem("");
    setAskedAt(job.at);
    try {
      await setDoc(doc(db, "servers", serverId, "catalogRuns", name), { at: serverTimestamp() });
    } catch (e) {
      console.warn("CatalogJobs: run not requested", e);
      setAskedAt(null);
      setProblem("The request could not be sent. Check your connection and try again.");
    }
  };

  const status = !job.available
    ? off
    : asking
      ? "Asking the bot…"
      : job.state === "queued"
        ? "Waiting for the job running now to finish"
        : job.state === "running"
          ? "Running now…"
          : problem || job.text;
  const finished = !busy && !problem && (job.state === "done" || job.state === "failed");

  return (
    <li className="flex flex-wrap items-start gap-2 rounded-lg border px-3 py-2">
      <div className="min-w-48 flex-1">
        <p className="font-medium">{label}</p>
        <p id={`${id}-does`} className="text-xs text-muted-foreground">
          {does}
        </p>
        <p className="text-xs">
          <span
            aria-live="polite"
            className={
              !busy && (problem || job.state === "failed") ? "font-medium text-destructive" : ""
            }
          >
            {status}
          </span>
          {finished && (
            <span className="text-muted-foreground"> ({sinceTime(job.at, now)})</span>
          )}
        </p>
      </div>
      <Button
        type="button"
        variant="outline"
        className="h-11 px-3 data-disabled:opacity-50"
        disabled={!job.available || busy || resting}
        // Stays focusable, so pressing it does not throw the keyboard focus away.
        focusableWhenDisabled
        aria-label={`Run now: ${label}`}
        aria-describedby={`${id}-does`}
        onClick={() => void run()}
      >
        {busy ? (
          <LoaderCircle aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
        ) : (
          <Play aria-hidden="true" />
        )}
        {busy ? "Running" : resting ? "Resting" : "Run now"}
      </Button>
    </li>
  );
}
