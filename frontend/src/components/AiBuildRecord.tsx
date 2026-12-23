import type { ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { OriginBadge } from "./AiOrigin";
import { VoicePrompt } from "./VoicePrompt";
import { tookText } from "../lib/aiBuild";
import type { AiCatalogFilters, AiLogEntry, AiPlaylist, AiStageTiming } from "../types";

type Pick = Extract<AiLogEntry, { kind: "pick" }>;
type Skip = Extract<AiLogEntry, { kind: "skip" }>;
type Decision = Pick | Skip;

const HOW: Record<Pick["how"], string> = {
  "title+artist": "title and artist both matched",
  title: "title matched",
  artist: "first result by the artist — the title did not match",
  remembered: "its link was already known",
};

type CatalogStep = Extract<AiLogEntry, { kind: "catalog" }>;

// Why the catalog had no answer, completing "…was asked first, but …".
const NO_ANSWER: Record<Exclude<CatalogStep["outcome"], "picked">, (e: CatalogStep) => string> = {
  small: (e) => `it holds only ${e.size} described ${e.size === 1 ? "song" : "songs"} so far`,
  "needs-web": () => "the request is about what is current, which a list of songs cannot know",
  thin: (e) =>
    `only ${e.matched} of its ${e.size} songs met the request — too few to fill the playlist`,
  failed: () => "it could not be asked",
};

/** What the request was read as, one line per kind of requirement. */
function filterLines(f: AiCatalogFilters | undefined): string[] {
  if (!f) return [];
  const lines: string[] = [];
  if (f.artists?.length) lines.push(`Artists: ${f.artists.join(", ")}`);
  if (f.excludeArtists?.length) lines.push(`Not by: ${f.excludeArtists.join(", ")}`);
  if (f.dateFrom && f.dateTo) lines.push(`Released: ${f.dateFrom} to ${f.dateTo}`);
  else if (f.dateFrom) lines.push(`Released: since ${f.dateFrom}`);
  else if (f.dateTo) lines.push(`Released: up to ${f.dateTo}`);
  if (f.genres?.length) lines.push(`Genres: ${f.genres.join(", ")}`);
  if (f.moods?.length) lines.push(`Moods: ${f.moods.join(", ")}`);
  if (f.languages?.length) lines.push(`Language: ${f.languages.join(", ")}`);
  if (f.performer) lines.push(`Performed by: ${f.performer} artists`);
  if (f.vibe) lines.push(`Sound: ${f.vibe}`);
  return lines;
}

function CatalogStepBody({ e }: { e: CatalogStep }) {
  if (e.outcome !== "picked") {
    const why = NO_ANSWER[e.outcome];
    return (
      <p>
        The bot’s own song catalog was asked first, but {why ? why(e) : "it had no answer"}.
      </p>
    );
  }
  const lines = filterLines(e.filters);
  const criteria = e.criteria ?? [];
  return (
    <>
      <p>
        The bot’s own song catalog was asked before any web search. Of the {e.size} songs it could
        offer, {e.matched} met the request; the AI was shown the {e.considered} closest and chose{" "}
        {e.chosen}.
        {e.taste
          ? ` Among songs that fit about equally, those closest to what this server plays most came first.`
          : ""}
      </p>
      {lines.length > 0 && (
        <div className="space-y-1">
          <p className="font-medium">The request was read as</p>
          <ul className="list-disc space-y-0.5 pl-5 marker:text-muted-foreground">
            {lines.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </div>
      )}
      {criteria.length > 0 && (
        <div className="space-y-1">
          <p className="font-medium">Checked every song against</p>
          <ul className="list-disc space-y-0.5 pl-5 marker:text-muted-foreground">
            {criteria.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </div>
      )}
      {e.note && (
        <p className="border-l-2 border-primary/50 pl-2 italic">
          <span className="not-italic text-muted-foreground">The AI’s note: </span>
          {e.note}
        </p>
      )}
    </>
  );
}

const WHY: Record<Skip["why"], string> = {
  "no-match": "no matching video on YouTube",
  "lookup-failed": "the YouTube lookup failed",
  duplicate: "same song or video as another pick",
  date: "outside the period asked for",
  "no-date": "no release date could be confirmed",
  unreleased: "not released yet",
  artist: "not by an artist asked for",
  excluded: "by an artist asked to be left out",
  performer: "not the kind of artist asked for",
  language: "in another language",
};

const song = (s: { title: string; artist: string }) =>
  s.artist ? `${s.artist} – ${s.title}` : s.title;

const quoted = (items: string[]) => items.map((q) => `“${q}”`).join(", ");

function searchDate(epochSeconds: number): string {
  if (!epochSeconds) return "an earlier date";
  return new Date(epochSeconds * 1000).toLocaleDateString([], {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

/** What was searched for, which sites were read, the model's step-by-step
 *  reasoning, and its own summary note. */
const EFFORT_LABEL: Record<string, string> = {
  quick: "Quick — one search, light checks",
  balanced: "Balanced — up to two searches, each song checked",
  thorough: "Thorough — up to four searches, every song verified",
};

const TIER_LABEL: Record<string, string> = {
  luna: "Luna",
  terra: "Terra",
  sol: "Sol",
  astra: "Astra",
};

/** Which model did the search: the tier that was chosen and the exact model
 *  that answered — and, when they are not the same thing, that too. */
function modelLine(tier?: string, model?: string, fellBack?: boolean): string | null {
  const name = tier ? TIER_LABEL[tier] : undefined;
  if (name && fellBack) {
    return `Model: ${name} was chosen but was not available, so the standard model${
      model ? ` (${model})` : ""
    } answered instead.`;
  }
  if (name) return `Model: ${name}${model ? ` (${model})` : ""}`;
  if (model) return `Model: standard (${model})`;
  return null;
}

function SearchTrail({
  queries,
  sources,
  note,
  reasoning,
  criteria,
  effort,
  tier,
  model,
  fellBack,
}: {
  queries: string[];
  sources: string[];
  note: string;
  reasoning: string[];
  criteria: string[];
  effort?: string;
  tier?: string;
  model?: string;
  fellBack?: boolean;
}) {
  const modelText = modelLine(tier, model, fellBack);
  return (
    <>
      {modelText && <p>{modelText}</p>}
      {effort && EFFORT_LABEL[effort] && <p>Search effort: {EFFORT_LABEL[effort]}</p>}
      {queries.length > 0 && <p>Searched for: {quoted(queries)}</p>}
      {sources.length > 0 && <p>Read: {sources.join(", ")}</p>}
      {criteria.length > 0 && (
        <div className="space-y-1">
          <p className="font-medium">Checked every song against</p>
          <ul className="list-disc space-y-0.5 pl-5 marker:text-muted-foreground">
            {criteria.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </div>
      )}
      {reasoning.length > 0 && (
        <div className="space-y-1">
          <p className="font-medium">The AI’s reasoning</p>
          <ol className="list-decimal space-y-1 pl-5 marker:text-muted-foreground">
            {reasoning.map((step, i) => (
              <li key={i}>{step}</li>
            ))}
          </ol>
        </div>
      )}
      {note && (
        <p className="border-l-2 border-primary/50 pl-2 italic">
          <span className="not-italic text-muted-foreground">The AI’s note: </span>
          {note}
        </p>
      )}
    </>
  );
}

const STAGE_LABEL: Record<AiStageTiming["stage"], string> = {
  history: "Reading the play history",
  understand: "Understanding the request",
  conditions: "Reading the conditions",
  catalog: "Choosing from the song catalog",
  search: "Searching the web",
  pick: "Checking songs and finding them on YouTube",
};

const EFFORT_NAME: Record<string, string> = {
  quick: "Quick",
  balanced: "Balanced",
  thorough: "Thorough",
};

interface SettingsRow extends Omit<AiStageTiming, "seconds"> {
  seconds?: number; // absent when it was not measured
}

/** The table's rows. A playlist made before stages were timed still knows
 *  which model and effort each of its web searches used. */
function settingsRows(playlist: AiPlaylist, log: AiLogEntry[]): SettingsRow[] {
  if (Array.isArray(playlist.timing)) return playlist.timing;
  return log.flatMap((e) =>
    e.kind === "search" && (e.model || e.effort)
      ? [{ stage: "search" as const, model: e.model ?? "", tier: e.tier, effort: e.effort,
           fellBack: e.fellBack, searches: e.searches }]
      : [],
  );
}

function modelCell(row: SettingsRow): ReactNode {
  if (!row.model) return row.stage === "pick" || row.stage === "history" ? "No AI" : "—";
  const tier = row.tier ? TIER_LABEL[row.tier] : undefined;
  return (
    <>
      {tier && !row.fellBack ? `${tier} ` : ""}
      <span className={tier && !row.fellBack ? "text-muted-foreground" : ""}>{row.model}</span>
      {tier && row.fellBack && (
        <span className="block text-muted-foreground">{tier} was not available</span>
      )}
    </>
  );
}

function effortCell(row: SettingsRow): ReactNode {
  if (!row.model && !row.effort) return "—";
  return (
    <>
      {(row.effort && EFFORT_NAME[row.effort]) || "Model default"}
      {row.thinking && (
        <span className="block text-muted-foreground">thinking: {row.thinking}</span>
      )}
    </>
  );
}

/** What each step ran on and how long it took, with the total. */
function SettingsTable({ playlist, log }: { playlist: AiPlaylist; log: AiLogEntry[] }) {
  const rows = settingsRows(playlist, log);
  if (rows.length === 0) return null;
  const total = playlist.stats?.seconds;
  const measured = Array.isArray(playlist.timing);
  // Saving, and the small steps between the measured ones: shown, so that
  // the column adds up to its total.
  const rest =
    measured && total !== undefined
      ? total - rows.reduce((sum, row) => sum + (row.seconds ?? 0), 0)
      : 0;
  const cell = "py-1 pr-3 align-top [overflow-wrap:anywhere]";
  const time = "whitespace-nowrap py-1 text-right align-top tabular-nums";
  return (
    <table className="w-full text-left text-xs text-foreground">
      <caption className="pb-1 text-left font-medium">Settings and time</caption>
      <thead className="text-muted-foreground">
        <tr className="border-b border-border">
          <th scope="col" className={`${cell} font-medium`}>Step</th>
          <th scope="col" className={`${cell} font-medium`}>Model</th>
          <th scope="col" className={`${cell} font-medium`}>Effort</th>
          <th scope="col" className={`${time} font-medium`}>Time</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => (
          <tr key={i} className="border-b border-border/50">
            <th scope="row" className={`${cell} font-normal`}>
              {STAGE_LABEL[row.stage] ?? row.stage}
              {row.searches ? ` (${row.searches} ${row.searches === 1 ? "search" : "searches"})` : ""}
              {row.failed && <span className="block text-muted-foreground">did not succeed</span>}
            </th>
            <td className={cell}>{modelCell(row)}</td>
            <td className={cell}>{effortCell(row)}</td>
            <td className={time}>
              {row.seconds === undefined ? "not measured" : tookText(row.seconds)}
            </td>
          </tr>
        ))}
        {rest >= 0.1 && (
          <tr className="border-b border-border/50">
            <th scope="row" className={`${cell} font-normal`}>Everything else</th>
            <td className={cell}>No AI</td>
            <td className={cell}>—</td>
            <td className={time}>{tookText(rest)}</td>
          </tr>
        )}
      </tbody>
      {total !== undefined && (
        <tfoot>
          <tr className="font-medium">
            <th scope="row" colSpan={3} className={`${cell} font-medium`}>Total</th>
            <td className={time}>{tookText(total)}</td>
          </tr>
        </tfoot>
      )}
    </table>
  );
}

function Step({ badge, children }: { badge: ReactNode; children: ReactNode }) {
  return (
    <li className="space-y-1">
      <div>{badge}</div>
      <div className="space-y-1 text-xs text-foreground">{children}</div>
    </li>
  );
}

/**
 * How one AI playlist was made, from the record the bot saved with it.
 *
 * It opens with the words the request was recognised as (VoicePrompt), and a
 * table of the model, effort and time of each step. `large` is for the
 * full-screen view: the same record, one text size up. Then two parts. First, WHERE the songs came from — each source under its own
 * label (play history, web search, earlier web search), with what was
 * searched, which sites were read and the model's note on how it chose.
 * Then every candidate in the order it was considered, with the YouTube
 * result it was matched to and on what grounds, or why it was passed over.
 *
 * Everything here is plain text. Site names are never links: they are host
 * names taken from a search, shown to say where songs came from, not to be
 * followed.
 */
export function AiBuildRecord({
  playlist,
  large = false,
}: {
  playlist: AiPlaylist;
  large?: boolean;
}) {
  const log = Array.isArray(playlist.log) ? playlist.log : [];
  if (log.length === 0) {
    return (
      <div className="space-y-3">
        <VoicePrompt prompt={playlist.prompt} large={large} />
        <p className="text-xs text-muted-foreground">
          No record was kept for this playlist — it was made before records existed.
        </p>
      </div>
    );
  }
  const steps = log.filter((e) => e.kind !== "pick" && e.kind !== "skip");
  const decisions = log.filter((e): e is Decision => e.kind === "pick" || e.kind === "skip");
  const stats = playlist.stats;

  return (
    <div
      className={large ? "space-y-5 [&_.text-xs]:text-sm" : "space-y-3"}
    >
      <VoicePrompt prompt={playlist.prompt} large={large} />
      <SettingsTable playlist={playlist} log={log} />
      <ol className="space-y-3">
        {steps.map((e, i) => {
          switch (e.kind) {
            case "understand":
              // How the request was read before anything was built from it.
              return (
                <li key={i} className="text-xs text-foreground">
                  {e.changed ? (
                    <p>
                      <span className="text-muted-foreground">Heard </span>“{e.heard}”
                      <span className="text-muted-foreground"> — understood as </span>“{e.topic}”
                    </p>
                  ) : null}
                  {e.summary && (
                    <p>
                      <span className="text-muted-foreground">Read as: </span>
                      {e.summary}
                    </p>
                  )}
                </li>
              );
            case "conditions": {
              const lines = filterLines(e.filters);
              const checks = e.checks ?? [];
              if (lines.length === 0) return null;
              return (
                <li key={i} className="space-y-1 text-xs text-foreground">
                  <p className="font-medium">Conditions read from your words</p>
                  <ul className="list-disc space-y-0.5 pl-5 marker:text-muted-foreground">
                    {lines.map((line, n) => (
                      <li key={n}>{line}</li>
                    ))}
                  </ul>
                  {e.fresh && (
                    <p className="text-muted-foreground">
                      This request is about time, so songs from earlier searches were not reused.
                    </p>
                  )}
                  {checks.length === 0 && (
                    <p className="text-muted-foreground">
                      None of these can be checked exactly; whether a song fits was the AI’s
                      judgement.
                    </p>
                  )}
                </li>
              );
            }
            case "check": {
              const out = Object.values(e.rejected ?? {}).reduce((sum, n) => sum + n, 0);
              const rules = e.rules ?? [];
              return (
                <li key={i} className="space-y-1 text-xs text-foreground">
                  {rules.length > 0 && (
                    <>
                      <p className="font-medium">The bot checked every song</p>
                      <ul className="list-disc space-y-0.5 pl-5 marker:text-muted-foreground">
                        {rules.map((rule, n) => (
                          <li key={n}>{rule}</li>
                        ))}
                      </ul>
                    </>
                  )}
                  <p>
                    {e.passed} passed{out > 0 ? `, ${out} did not fit and were left out` : ""}.
                    {e.confirmed > 0
                      ? ` A music store confirmed ${e.confirmed} of the release dates.`
                      : ""}
                  </p>
                </li>
              );
            }
            case "history":
              return (
                <Step key={i} badge={<OriginBadge origin="history" />}>
                  <p>
                    Took the {e.found} {e.which === "top" ? "most played" : "most recently played"}{" "}
                    tracks from this server’s play history. No AI and no web search were used.
                  </p>
                </Step>
              );
            case "taste":
              return (
                <Step key={i} badge={<OriginBadge origin="history" />}>
                  <p>
                    Read {e.tracks} tracks this server plays — titles and artists only — and gave
                    them to the AI as a guide to its taste.
                  </p>
                </Step>
              );
            case "search":
              return (
                <Step key={i} badge={<OriginBadge origin="web" />}>
                  <p>
                    The AI searched the web
                    {e.taste ? ", steered by the play history above" : ""} and suggested {e.found}{" "}
                    songs ({e.added} new to this topic).
                  </p>
                  <SearchTrail
                    queries={e.queries ?? []}
                    sources={e.sources ?? []}
                    note={e.note}
                    reasoning={e.reasoning ?? []}
                    criteria={e.criteria ?? []}
                    effort={e.effort}
                    tier={e.tier}
                    model={e.model}
                    fellBack={e.fellBack}
                  />
                </Step>
              );
            case "pool":
              return (
                <Step key={i} badge={<OriginBadge origin="pool" />}>
                  <p>
                    No new web search was run for this playlist. Its songs were drawn from {e.size}{" "}
                    found by a web search on {searchDate(e.searchedAt)}.
                  </p>
                  <SearchTrail
                    queries={e.queries ?? []}
                    sources={e.sources ?? []}
                    note={e.note}
                    reasoning={e.reasoning ?? []}
                    criteria={e.criteria ?? []}
                    effort={e.effort}
                    tier={e.tier}
                    model={e.model}
                  />
                </Step>
              );
            case "catalog":
              return e.outcome === "picked" ? (
                <Step key={i} badge={<OriginBadge origin="catalog" />}>
                  <CatalogStepBody e={e} />
                </Step>
              ) : (
                <li key={i} className="text-xs text-muted-foreground">
                  <CatalogStepBody e={e} />
                </li>
              );
            case "no_search":
              return (
                <li key={i} className="flex items-start gap-1.5 text-xs text-foreground">
                  <AlertTriangle aria-hidden="true" className="mt-0.5 h-3.5 w-3.5 shrink-0 text-chart-3" />
                  <p>
                    A fresh web search was due but{" "}
                    {e.why === "daily-limit"
                      ? "today’s search limit had been reached"
                      : "the search failed"}
                    , so songs the bot already had were used.
                  </p>
                </li>
              );
            default:
              return null;
          }
        })}
      </ol>

      {decisions.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-medium text-foreground">
            Songs considered, in order ({decisions.length})
          </p>
          <ol className="space-y-1">
            {decisions.map((d, i) => (
              <li key={i} className="flex items-start gap-2 text-xs">
                <span
                  className={
                    d.kind === "pick"
                      ? "mt-px w-14 shrink-0 rounded-full bg-accent/15 px-1.5 text-center text-[10px] font-medium leading-4 text-accent"
                      : "mt-px w-14 shrink-0 rounded-full bg-muted px-1.5 text-center text-[10px] font-medium leading-4 text-muted-foreground"
                  }
                >
                  {d.kind === "pick" ? "Picked" : "Skipped"}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="text-foreground">{song(d.candidate)}</span>
                  {d.reason && (
                    <span className="block text-muted-foreground">Suggested because: {d.reason}</span>
                  )}
                  {d.kind === "pick" ? (
                    <span className="block text-muted-foreground">
                      {d.how === "remembered" ? "" : `YouTube: ${song(d.track)} — `}
                      {HOW[d.how] ?? d.how}
                      {d.released ? ` — released ${d.released}` : ""}
                    </span>
                  ) : (
                    <span className="block text-muted-foreground">
                      {WHY[d.why] ?? d.why}
                      {d.detail && d.why !== "no-date" && d.why !== "duplicate"
                        ? ` (${d.detail})`
                        : ""}
                    </span>
                  )}
                </span>
              </li>
            ))}
          </ol>
        </div>
      )}

      {stats && (
        <p className="text-xs text-muted-foreground">
          {stats.picked} picked
          {decisions.length > 0 ? ` of ${decisions.length} considered` : ""}
          {stats.skipped > 0 ? ` · ${stats.skipped} had no match` : ""}
          {stats.rejected ? ` · ${stats.rejected} did not fit the request` : ""} · took{" "}
          {tookText(stats.seconds)}
        </p>
      )}
    </div>
  );
}
