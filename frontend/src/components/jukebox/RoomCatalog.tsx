import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from "react";
import { addDoc, collection, deleteDoc, doc, serverTimestamp, setDoc } from "firebase/firestore";
import { Plus, Search, X } from "lucide-react";
import { db } from "../../firebase";
import { useCatalogJobs, useGrowKeywords } from "../../hooks/useCatalog";
import { KEYWORD_MAX, checkKeyword, everyText, keywordStatusText, sinceTime } from "../../lib/catalog";
import {
  TRACK_FILTERS, factsText, inFilter, matchesSearch, originText, safeTrackUrl, stateText, type TrackFilter,
} from "../../lib/catalogTracks";
import { getIdentityName } from "../../lib/identity";
import { many } from "../../lib/jukebox";
import { PROBLEMS } from "../../lib/memberAccess";
import type { CatalogJob, CatalogJobName, CatalogStatus, CatalogTrack, GrowKeyword } from "../../types";
import { Disc } from "./Disc";
import { drop } from "./feel";
import { Menu } from "./kit";
import { Members } from "./Members";
import { colourOf, songItems } from "./parts";
import { useJukebox, useNow } from "./session";

const count = (n: number) => n.toLocaleString("en-US");
/** The shared texts are lists set with dots; here they read as a sentence. */
const plain = (text: string) => text.replaceAll(" · ", ", ").replaceAll(" — ", ": ");
const lower = (text: string) => (text ? text[0].toLowerCase() + text.slice(1) : text);

/** The bot's own list of songs, and what it goes looking for to make it longer. */
export function RoomCatalog() {
  const { catalog, serverId } = useJukebox();
  const now = useNow() / 1000;
  return (
    <div className="two">
      <section>
        {catalog ? (
          <>
            <h2>{count(catalog.songs)} {catalog.songs === 1 ? "song" : "songs"} the bot knows</h2>
            <p className="soft">
              {count(catalog.playable)} {catalog.playable === 1 ? "is" : "are"} ready to play and{" "}
              {count(catalog.addedLately)} {catalog.addedLately === 1 ? "was" : "were"} added this week. AI playlists
              look here first.
            </p>
          </>
        ) : (
          <>
            <h2>Songs the bot knows</h2>
            <p className="soft" role="status">
              {catalog === undefined ? "Asking the bot…"
                : "This bot has not reported a song catalog yet. Words you add are saved, and searched once it does."}
            </p>
          </>
        )}
        <Words key={serverId} status={catalog ?? null} now={now} />
      </section>
      {catalog && (
        <section>
          <Jobs schedule={catalog.schedule} />
          <Reads status={catalog} now={now} />
        </section>
      )}
      {catalog && (
        <section className="whole">
          <h2 className="later">Everything in the catalog</h2>
          <Members what="its songs">{() => <Songs now={now} />}</Members>
        </section>
      )}
    </div>
  );
}

// ── words to look for ──────────────────────────────────────────────────

function Words({ status, now }: { status: CatalogStatus | null; now: number }) {
  const { serverId, say } = useJukebox();
  const words = useGrowKeywords(serverId, true);
  const [typed, setTyped] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  const schedule = status?.schedule;
  const limit = schedule?.perServerLimit ?? 10;
  const full = words.length >= limit;

  const add = async (e: FormEvent) => {
    e.preventDefault();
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
      console.warn("RoomCatalog: word not added", e);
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
      console.warn("RoomCatalog: word not removed", e);
      say(`${word.keyword} could not be taken off. Try again.`);
    }
  };

  const left = schedule ? Math.max(0, schedule.dailySearches - schedule.searchesToday) : 0;
  return (
    <>
      <h2 className="later">Words to look for</h2>
      <p className="soft" style={{ marginBottom: 10 }}>
        {schedule && (schedule.keywordsEnabled
          ? `Each word is searched ${everyText(schedule.intervalHours).replace(/ 1 day$/, " day")}. ${many(left, "search", "searches")} left today, for all servers. `
          : "Searches are switched off on this bot, so words are saved but not searched. ")}
        {words.length} of {limit} words used.
      </p>
      <form className="newword" onSubmit={add} noValidate>
        <div className="field">
          <input ref={field} aria-label="New word to look for" placeholder="A genre, an artist, a game"
            value={typed} maxLength={KEYWORD_MAX} autoComplete="off" disabled={full}
            aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined}
            onChange={(e) => {
              setTyped(e.target.value);
              if (error) setError("");
            }} />
        </div>
        <button className="btn" disabled={busy || full || !typed.trim()}>Add word</button>
      </form>
      {error && <p id={`${id}-error`} role="alert" className="wrong">{error}</p>}
      {!words.length && (
        <p className="soft">
          An artist brings their newest and best-known songs; a genre, a game or a show brings its recent ones.
        </p>
      )}
      {words.map((word) => (
        <div className="fact" key={word.id}>
          <div>
            <strong>{word.keyword}</strong>
            <p>{plain(keywordStatusText(word, now, limit))}{word.addedBy && `, added by ${word.addedBy}`}</p>
          </div>
          <button type="button" className="ico" aria-label={`Stop looking for ${word.keyword}`} title="Stop looking"
            onClick={() => void remove(word)}>
            <X aria-hidden="true" size={20} />
          </button>
        </div>
      ))}
    </>
  );
}

// ── jobs ───────────────────────────────────────────────────────────────

/** How long the bot is given to pick a request up before it is said it didn't. */
const ANSWER_MS = 30_000;

const JOBS: { name: CatalogJobName; label: string; does: string; off: string }[] = [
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

function Jobs({ schedule }: { schedule: CatalogStatus["schedule"] }) {
  const jobs = useCatalogJobs(true);
  const known = JOBS.filter(({ name }) => jobs?.[name]);
  if (!known.length) return null;
  const left = Math.max(0, schedule.dailySearches - schedule.searchesToday);
  return (
    <>
      <h2>Jobs that keep it growing</h2>
      <p className="soft">They run on their own. Run one now if you cannot wait.</p>
      {known.map(({ name, label, does, off }) => (
        <JobRow key={name} name={name} label={label} off={off} job={jobs![name]!}
          does={name === "grow-keywords"
            ? `${does} Uses one of the day's ${many(schedule.dailySearches, "search", "searches")}, ${left} left.`
            : does} />
      ))}
    </>
  );
}

function JobRow({ name, label, does, off, job }: {
  name: CatalogJobName; label: string; does: string; off: string; job: CatalogJob;
}) {
  const { serverId } = useJukebox();
  // The bot's state when the button was pressed; a different one is its answer.
  const [askedAt, setAskedAt] = useState<number | null>(null);
  const [problem, setProblem] = useState("");
  const now = useNow(10_000) / 1000;
  const id = useId();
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
      console.warn("RoomCatalog: run not requested", e);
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
  return (
    <div className="fact">
      <div>
        <strong>{label}</strong>
        <p id={`${id}-does`}>{does}</p>
        <p>
          <span aria-live="polite" className={!busy && (problem || job.state === "failed") ? "wrong" : undefined}>
            {text}
          </span>
          {finished && job.available && `${text ? ", " : ""}${sinceTime(job.at, now)}`}
        </p>
      </div>
      {/* Stays focusable while it cannot be pressed, so a press does not throw the focus away. */}
      <button type="button" className="btn" aria-label={`Run now: ${label}`} aria-describedby={`${id}-does`}
        aria-disabled={blocked || undefined} onClick={() => void run()}>
        {busy ? "Running" : resting ? "Resting" : "Run now"}
      </button>
    </div>
  );
}

function Reads({ status, now }: { status: CatalogStatus; now: number }) {
  const { playlists, builtinKeywords, schedule } = status;
  return (
    <>
      {playlists.length > 0 && (
        <>
          <h2 className="later">Lists it always reads</h2>
          <ul className="chips">
            {playlists.map((list, i) => (
              <li className="chip set" key={i}>
                {list.name || "A chart playlist"}
                <small>
                  {list.lastReadAt > 0 ? `${sinceTime(list.lastReadAt, now)}, ${count(list.newEntries)} new` : "not read yet"}
                </small>
              </li>
            ))}
          </ul>
        </>
      )}
      {builtinKeywords.length > 0 && (
        <>
          <h2 className="later">Words it always looks for</h2>
          <ul className="chips">
            {builtinKeywords.map((word) => (
              <li className="chip set" key={word.keyword}
                title={plain(keywordStatusText(word, now, schedule.perServerLimit))}>
                {word.keyword}
                <small>{word.lastRunAt ? `${sinceTime(word.lastRunAt, now)}, ${count(word.lastAdded ?? 0)} new` : "not searched yet"}</small>
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

// ── every song ─────────────────────────────────────────────────────────

const PAGE = 50;

function Songs({ now }: { now: number }) {
  const { tracks, problem, total } = useJukebox();
  const [filter, setFilter] = useState<TrackFilter>("all");
  const [search, setSearch] = useState("");
  const [shown, setShown] = useState(PAGE);
  const found = useMemo(() => (tracks ?? []).filter((t) => matchesSearch(t, search)), [tracks, search]);
  const sorted = useMemo(
    () => Object.fromEntries(TRACK_FILTERS.map(({ id }) => [id, found.filter((t) => inFilter(t, id, now))])) as
      Record<TrackFilter, CatalogTrack[]>,
    [found, now],
  );
  if (!tracks) return <p className="soft" role="status">{problem ? PROBLEMS[problem] : "Loading the songs…"}</p>;
  const listed = sorted[filter];
  return (
    <>
      <div className="sift">
        <div className="racks" role="group" aria-label="Show">
          {TRACK_FILTERS.map(({ id, label }) => (
            <button key={id} type="button" className="rack" aria-pressed={filter === id}
              onClick={() => {
                setFilter(id);
                setShown(PAGE);
              }}>
              {label} <small>{count(sorted[id].length)}</small>
            </button>
          ))}
        </div>
        <div className="field">
          <Search aria-hidden="true" size={18} />
          <input type="search" aria-label="Search the catalog's songs" placeholder="Title, artist, genre, mood or year"
            value={search} onChange={(e) => {
              setSearch(e.target.value);
              setShown(PAGE);
            }} />
        </div>
      </div>
      {!listed.length && <p className="soft">{tracks.length ? "No songs match." : "The catalog is empty so far."}</p>}
      {listed.slice(0, shown).map((track) => <TrackRow key={track.id} track={track} now={now} />)}
      {listed.length > shown && (
        <button type="button" className="btn more" onClick={() => setShown((n) => n + PAGE)}>
          Show more ({count(listed.length - shown)} left)
        </button>
      )}
      {(problem || total > tracks.length) && (
        <p className="soft" style={{ marginTop: 10 }}>
          {problem ? PROBLEMS[problem]
            : `Only the newest ${count(tracks.length)} of ${count(total)} songs are listed.`}
        </p>
      )}
    </>
  );
}

function TrackRow({ track, now }: { track: CatalogTrack; now: number }) {
  const jb = useJukebox();
  const song = jb.songOf(track);
  const url = safeTrackUrl(track.url);
  const facts = [
    factsText(track), [...(track.genres ?? []), ...(track.moods ?? [])].join(", "),
  ].filter(Boolean).map(plain).join(", ");
  return (
    <div className="fact track">
      <Disc song={song} size={36} />
      <div>
        <strong>
          {url ? <a href={url} target="_blank" rel="noopener noreferrer">{track.title}</a> : track.title}
        </strong>
        {track.artist && <span className="quietly"> {track.artist}</span>}
        <p>
          {[plain(originText(track)), `added ${sinceTime(track.addedAt, now)}`, lower(stateText(track))].filter(Boolean).join(", ")}
        </p>
        {facts && <p>{facts}</p>}
      </div>
      {track.url && (
        <>
          <button type="button" className="ico" aria-label={`Add ${track.title} to the queue`} title="Add to queue"
            onClick={(e) => {
              drop(e.currentTarget, colourOf(song));
              jb.add(song);
            }}>
            <Plus aria-hidden="true" size={20} />
          </button>
          <Menu label={`More for ${track.title}`} items={songItems(jb, song).slice(1)} />
        </>
      )}
    </div>
  );
}
