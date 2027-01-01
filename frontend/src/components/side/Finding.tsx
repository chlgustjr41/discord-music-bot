import { useId, useMemo, useState } from "react";
import { ChevronDown, Play, Plus, X } from "lucide-react";
import { useCatalogJobs } from "../../hooks/useCatalog";
import { KEYWORD_MAX, everyText, keywordStatusText, sinceTime } from "../../lib/catalog";
import {
  TRACK_FILTERS, factsText, inFilter, matchesSearch, originText, stateText, type TrackFilter,
} from "../../lib/catalogTracks";
import { cap, many } from "../../lib/jukebox";
import { SEARCH_QUERY_MAX } from "../../lib/limits";
import { PROBLEMS } from "../../lib/memberAccess";
import type { CatalogJob, CatalogJobName, CatalogStatus, CatalogTrack } from "../../types";
import { JOBS, count, lower, plain, useJob, useWords } from "../jukebox/catalogWork";
import { useJukebox, useNow } from "../jukebox/session";
import { useSide } from "./context";
import { Flag } from "./Flag";
import { Button, Chips, IconButton, Picture, SearchField, Seek } from "./kit";
import { Members } from "./Members";
import { openMenu } from "./menus";
import { AddOne } from "./SongList";
import { songMenu } from "./songMenus";
import { useShared } from "./together";
import { cx } from "./tools";
import { useTurn } from "./useTurn";
import { Who } from "./Who";

/** What the bot looks for on its own, and every song it has found. */
export function Finding() {
  const { catalog } = useJukebox();
  const now = useNow() / 1000;
  return (
    <>
      <p className="hint" role="status">
        {catalog
          ? `The bot knows ${many(catalog.songs, "song")}. ${count(catalog.playable)} ${catalog.playable === 1 ? "is" : "are"} ready to play, and ${count(catalog.addedLately)} ${catalog.addedLately === 1 ? "is" : "are"} new this week. AI playlists look here first.`
          : catalog === undefined ? "Asking the bot…"
          : "This bot has not reported its songs yet. Words you add are saved, and searched once it does."}
      </p>
      <Words status={catalog ?? null} now={now} />
      {catalog && (
        <>
          <Always status={catalog} now={now} />
          <Jobs schedule={catalog.schedule} />
          <h2>Every song the bot knows</h2>
          <Members what="The list of songs">{() => <Songs now={now} />}</Members>
        </>
      )}
    </>
  );
}

function Words({ status, now }: { status: CatalogStatus | null; now: number }) {
  const shared = useShared("word");
  const { words, typed, type, error, busy, full, limit, left, field, add, remove } = useWords(status, shared);
  const turn = useTurn("word");
  const schedule = status?.schedule;
  const id = useId();
  return (
    <>
      <h2>Words to look for</h2>
      <form className="find" noValidate onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}>
        <label className={cx("field", turn.by && "taken")}>
          <input ref={field} value={typed} maxLength={KEYWORD_MAX} autoComplete="off" disabled={full}
            placeholder="A singer, a genre, a game" aria-label="A word to look for"
            aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined}
            onChange={(e) => type(e.target.value)} {...turn.field} />
          {turn.by && <Flag id={turn.by} does="is typing" />}
        </label>
        <button className="btn" disabled={busy || full || !typed.trim()}><Plus aria-hidden="true" size={24} /><span>Add word</span></button>
      </form>
      {error && <p id={`${id}-error`} role="alert" className="wrong">{error}</p>}
      <p className="hint after-form">
        {words.length ? `${words.length} of ${limit} words used. ` : "An artist brings their newest and best-known songs; a genre, a game or a show brings its recent ones. "}
        {schedule && (schedule.keywordsEnabled
          ? `Each word is searched ${everyText(schedule.intervalHours).replace(/ 1 day$/, " day")}; ${many(left, "search", "searches")} left today, for all servers.`
          : "Searches are switched off on this bot, so words are saved but not searched.")}
      </p>
      <ul className="rows events">
        {words.map((word) => (
          <li key={word.id}>
            <span>
              <b>{word.keyword}</b>
              <span>{cap(plain(keywordStatusText(word, now, limit)))}{word.addedBy && <>. Added by <Who name={word.addedBy} /></>}</span>
            </span>
            <IconButton icon={X} tip="Stop looking" aria-label={`Stop looking for ${word.keyword}`} onClick={() => void remove(word)} />
          </li>
        ))}
      </ul>
    </>
  );
}

/** What it reads and looks for whether or not anyone adds a word. */
function Always({ status, now }: { status: CatalogStatus; now: number }) {
  const { playlists, builtinKeywords } = status;
  const list = (title: string, rows: { name: string; note: string }[]) => rows.length > 0 && (
    <>
      <h2>{title}</h2>
      <ul className="rows events slim">
        {rows.map(({ name, note }, i) => <li key={i}><span><b>{name}</b><span>{note}</span></span></li>)}
      </ul>
    </>
  );
  return (
    <>
      {list("Lists it always reads", playlists.map((p) => ({
        name: p.name || "A chart playlist",
        note: p.lastReadAt > 0 ? `Read ${sinceTime(p.lastReadAt, now)}, ${count(p.newEntries)} new` : "Not read yet",
      })))}
      {list("Words it always looks for", builtinKeywords.map((w) => ({
        name: w.keyword,
        note: w.lastRunAt ? `Searched ${sinceTime(w.lastRunAt, now)}, ${count(w.lastAdded ?? 0)} new` : "Not searched yet",
      })))}
    </>
  );
}

function Jobs({ schedule }: { schedule: CatalogStatus["schedule"] }) {
  const jobs = useCatalogJobs(true);
  const known = JOBS.filter(({ name }) => jobs?.[name]);
  if (!known.length) return null;
  const left = Math.max(0, schedule.dailySearches - schedule.searchesToday);
  return (
    <>
      <h2>Jobs that run on their own</h2>
      <ul className="rows events">
        {known.map(({ name, label, does, off }) => (
          <JobRow key={name} name={name} label={label} off={off} job={jobs![name]!}
            does={name === "grow-keywords"
              ? `${does} Uses one of the day's ${many(schedule.dailySearches, "search", "searches")}, ${left} left.` : does} />
        ))}
      </ul>
    </>
  );
}

function JobRow({ name, label, does, off, job }: {
  name: CatalogJobName; label: string; does: string; off: string; job: CatalogJob;
}) {
  const { text, wrong, since, busy, resting, blocked, run } = useJob(name, job, off);
  const id = useId();
  return (
    <li>
      <span>
        <b>{label}</b>
        <span id={id}>{does}</span>
        <span aria-live="polite" className={cx(wrong && "wrong")}>{text}{since && `${text ? ", " : ""}${since}`}</span>
      </span>
      {/* Stays focusable while it cannot be pressed, so a press does not throw the focus away. */}
      <Button icon={Play} className={cx(blocked && "off")} aria-label={`Run now: ${label}`} aria-describedby={id}
        aria-disabled={blocked || undefined} onClick={() => void run()}>
        {busy ? "Running" : resting ? "Resting" : "Run now"}
      </Button>
    </li>
  );
}

const PAGE = 40;

function Songs({ now }: { now: number }) {
  const { tracks, problem, total } = useJukebox();
  const [filter, setFilter] = useShared<TrackFilter>("filter", TRACK_FILTERS.map((f) => f.id));
  const [search, setSearch] = useShared("bot");
  const [shown, setShown] = useState(PAGE);
  const found = useMemo(() => (tracks ?? []).filter((t) => matchesSearch(t, search)), [tracks, search]);
  const sorted = useMemo(
    () => Object.fromEntries(TRACK_FILTERS.map(({ id }) => [id, found.filter((t) => inFilter(t, id, now))])) as
      Record<TrackFilter, CatalogTrack[]>,
    [found, now],
  );
  if (!tracks) return <p className="hint" role="status">{problem ? PROBLEMS[problem] : "Loading the songs…"}</p>;
  const listed = sorted[filter];
  return (
    <>
      <Seek words={search.trim()}>
        <SearchField value={search} spot="bot" maxLength={SEARCH_QUERY_MAX} placeholder="Title, singer, genre, mood or year" label="Search the songs the bot knows"
          set={(value) => {
            setSearch(value);
            setShown(PAGE);
          }} />
      </Seek>
      <Chips label="Which songs" value={filter} options={TRACK_FILTERS.map(({ id, label }) => ({ id, text: label, count: sorted[id].length }))}
        set={(id) => {
          setFilter(id);
          setShown(PAGE);
        }} />
      {listed.length ? (
        <ul className="rows events">{listed.slice(0, shown).map((track) => <TrackRow key={track.id} track={track} now={now} />)}</ul>
      ) : <p className="hint">{tracks.length ? "No song fits. Try other words." : "The bot knows no songs yet."}</p>}
      {listed.length > shown && (
        <div className="line-up after">
          <Button icon={ChevronDown} onClick={() => setShown(shown + PAGE)}>Show more songs</Button>
          <p className="hint">{count(listed.length - shown)} more</p>
        </div>
      )}
      {(problem || total > tracks.length) && (
        <p className="hint">{problem ? PROBLEMS[problem] : `Only the newest ${count(tracks.length)} of ${count(total)} songs are listed.`}</p>
      )}
    </>
  );
}

function TrackRow({ track, now }: { track: CatalogTrack; now: number }) {
  const jb = useJukebox();
  const side = useSide();
  const song = jb.songOf(track);
  const facts = [factsText(track), [...(track.genres ?? []), ...(track.moods ?? [])].join(", ")].filter(Boolean).map(plain).join(", ");
  return (
    <li onContextMenu={(e) => openMenu(e, songMenu(side, jb, song))}>
      <Picture song={song} />
      <span>
        <b>{track.title}</b>
        <span>{[track.artist, facts].filter(Boolean).join(". ")}</span>
        <span>{[plain(originText(track)), `added ${sinceTime(track.addedAt, now)}`, lower(stateText(track))].filter(Boolean).join(", ")}</span>
      </span>
      <AddOne song={song} />
    </li>
  );
}
