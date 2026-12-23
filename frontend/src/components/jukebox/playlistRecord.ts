/**
 * How an AI playlist was made, in words: the record that the bot saved with
 * it, turned into sentences and lists. Pure; PlaylistHow.tsx shows them.
 *
 * Names of sites are plain text, never links: they come from a search and
 * say where songs came from, they are not there to be followed.
 */

import { ORIGIN_LABEL, origins, tookText } from "../../lib/aiBuild";
import { cap, many } from "../../lib/jukebox";
import type { AiBuildSong, AiCatalogFilters, AiLogEntry, AiPlaylist, AiStageTiming } from "../../types";

type Entry<K extends AiLogEntry["kind"]> = Extract<AiLogEntry, { kind: K }>;
type Picked = Entry<"pick">;
type Skipped = Entry<"skip">;

const TIER: Record<string, string> = { luna: "Luna", terra: "Terra", sol: "Sol", astra: "Astra" };

const EFFORT: Record<string, string> = {
  quick: "Quick: one search, light checks",
  balanced: "Balanced: up to two searches, each song checked",
  thorough: "Thorough: up to four searches, every song verified",
};

const HOW: Record<Picked["how"], string> = {
  "title+artist": "Title and artist both matched",
  title: "The title matched",
  artist: "The first result by the artist, as the title did not match",
  remembered: "Its link was already known",
};

const WHY: Record<Skipped["why"], string> = {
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

// Why the catalog had no answer, after "was asked first, but".
const NO_ANSWER: Record<Exclude<Entry<"catalog">["outcome"], "picked">, (e: Entry<"catalog">) => string> = {
  small: (e) => `it holds only ${many(e.size, "described song")} so far`,
  "needs-web": () => "the request is about what is current, which a list of songs cannot know",
  thin: (e) => `only ${e.matched} of its ${e.size} songs met the request, too few to fill the playlist`,
  failed: () => "it could not be asked",
};

const STAGE: Record<AiStageTiming["stage"], string> = {
  history: "Reading the play history",
  understand: "Understanding the request",
  conditions: "Reading the conditions",
  catalog: "Choosing from the song catalog",
  search: "Searching the web",
  pick: "Checking songs and finding them on YouTube",
};

const named = (s: AiBuildSong) => (s.artist ? `${s.title} by ${s.artist}` : s.title);
const quoted = (items: string[]) => items.map((q) => `“${q}”`).join(", ");

/** What the request was read as, one line for each kind of condition. */
export function filterLines(f: AiCatalogFilters | undefined): string[] {
  if (!f) return [];
  const list = (label: string, items: string[] | undefined) => (items?.length ? `${label}: ${items.join(", ")}` : "");
  return [
    list("Artists", f.artists),
    list("Not by", f.excludeArtists),
    f.dateFrom && f.dateTo ? `Released: ${f.dateFrom} to ${f.dateTo}`
      : f.dateFrom ? `Released: since ${f.dateFrom}`
      : f.dateTo ? `Released: up to ${f.dateTo}` : "",
    list("Genres", f.genres),
    list("Moods", f.moods),
    list("Language", f.languages),
    f.performer ? `Performed by: ${f.performer} artists` : "",
    f.vibe ? `Sound: ${f.vibe}` : "",
  ].filter(Boolean);
}

/** One step of the making: a sentence, and what is to be said about it. */
export interface Told {
  text: string;
  /** Something did not go as it should. */
  warn?: boolean;
  more: string[];
  lists: { title: string; lines: string[]; numbered?: boolean }[];
  /** The model's own words on how it chose. */
  note?: string;
}

/** Which model it was: the tier that was chosen and the exact model that
 *  answered, and when those are not the same thing, that too. */
function modelLine(e: { tier?: string; model?: string; fellBack?: boolean }): string {
  const tier = e.tier ? TIER[e.tier] : undefined;
  if (tier && e.fellBack) {
    return `Model: ${tier} was chosen but was not available, so the standard model${e.model ? ` (${e.model})` : ""} answered instead.`;
  }
  if (tier) return `Model: ${tier}${e.model ? ` (${e.model})` : ""}`;
  return e.model ? `Model: standard (${e.model})` : "";
}

const checked = (lines: string[] | undefined) =>
  lines?.length ? [{ title: "Checked every song against", lines }] : [];

/** What a web search, now or earlier, looked for and read. */
function trail(e: Entry<"search"> | Entry<"pool">): Pick<Told, "more" | "lists" | "note"> {
  return {
    more: [
      modelLine(e),
      e.effort && EFFORT[e.effort] ? `Search effort: ${EFFORT[e.effort]}` : "",
      e.queries?.length ? `Searched for: ${quoted(e.queries)}` : "",
      e.sources?.length ? `Read: ${e.sources.join(", ")}` : "",
    ].filter(Boolean),
    lists: [
      ...checked(e.criteria),
      ...(e.reasoning?.length ? [{ title: "The AI’s reasoning", lines: e.reasoning, numbered: true }] : []),
    ],
    note: e.note,
  };
}

function onDate(epochSeconds: number): string {
  if (!epochSeconds) return "an earlier date";
  return new Date(epochSeconds * 1000).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

function tell(e: AiLogEntry): Told | null {
  const plain = { more: [], lists: [] };
  switch (e.kind) {
    case "history":
      return {
        ...plain, text: `Took the ${e.found} ${e.which === "top" ? "most played" : "most recently played"} songs from this server’s play history`,
        more: ["No AI and no web search were used."],
      };
    case "understand":
      if (e.changed) return { ...plain, text: `Heard “${e.heard}”, understood as “${e.topic}”` };
      return e.topic ? { ...plain, text: `Understood the request: ${e.topic}` } : null;
    case "conditions": {
      const lines = filterLines(e.filters);
      if (!lines.length) return null;
      return {
        text: "Read the conditions from your words",
        lists: [{ title: "", lines }],
        more: [
          e.fresh ? "This request is about time, so songs from earlier searches were not reused." : "",
          e.checks?.length ? "" : "None of these can be checked exactly; whether a song fits was the AI’s judgement.",
        ].filter(Boolean),
      };
    }
    case "check": {
      const out = Object.values(e.rejected ?? {}).reduce((sum, n) => sum + n, 0);
      return {
        text: `Checked every song: ${e.passed} passed${out ? `, ${out} did not fit and were left out` : ""}`,
        lists: e.rules?.length ? [{ title: "", lines: e.rules }] : [],
        more: e.confirmed > 0 ? [`A music store confirmed ${e.confirmed} of the release dates.`] : [],
      };
    }
    case "taste":
      return {
        ...plain, text: `Read ${many(e.tracks, "song")} that this server plays, as a guide to its taste`,
        more: ["Only their titles and artists were given to the AI."],
      };
    case "search":
      return {
        text: `Searched the web${e.taste ? ", steered by the play history" : ""}, and found ${many(e.found, "song")}, ${e.added} of them new to this topic`,
        ...trail(e),
      };
    case "pool":
      return {
        text: `Drew from ${many(e.size, "song")} found by a web search on ${onDate(e.searchedAt)}; no new search was run`,
        ...trail(e),
      };
    case "catalog": {
      if (e.outcome !== "picked") {
        const why = NO_ANSWER[e.outcome];
        return { ...plain, text: `The bot’s own song catalog was asked first, but ${why ? why(e) : "it had no answer"}` };
      }
      const lines = filterLines(e.filters);
      return {
        text: `Asked the bot’s own song catalog before any web search, and chose ${many(e.chosen, "song")} from it`,
        more: [
          `Of the ${e.size} songs it could offer, ${e.matched} met the request, and the AI was shown the ${e.considered} closest.`,
          e.taste ? "Among songs that fit about equally, those closest to what this server plays most came first." : "",
        ].filter(Boolean),
        lists: [...(lines.length ? [{ title: "The request was read as", lines }] : []), ...checked(e.criteria)],
        note: e.note,
      };
    }
    case "no_search":
      return {
        ...plain, warn: true,
        text: `A new web search was due but ${e.why === "daily-limit" ? "today’s search limit had been reached" : "the search failed"}, so songs the bot already had were used`,
      };
    default:
      return null; // Picks and skips are listed apart; the rest is from a newer bot.
  }
}

export const logOf = (p: AiPlaylist): AiLogEntry[] => (Array.isArray(p.log) ? p.log : []);

/** The steps of the making, in the order they happened. */
export const toldSteps = (p: AiPlaylist): Told[] => logOf(p).map(tell).filter((t) => t !== null);

export interface Judged {
  song: AiBuildSong;
  why: string;
  /** Why the model suggested it. */
  reason: string;
}

/** The songs that made it, in the order they were considered. */
export const picks = (p: AiPlaylist): Judged[] =>
  logOf(p).filter((e) => e.kind === "pick").map((e) => ({
    song: e.candidate, reason: e.reason ?? "",
    why: [
      e.how === "remembered" ? "" : `On YouTube: ${named(e.track)}`,
      HOW[e.how] ?? e.how,
      e.released ? `Released ${e.released}` : "",
    ].filter(Boolean).join(". "),
  }));

/** The songs that did not, and why. */
export const skips = (p: AiPlaylist): Judged[] =>
  logOf(p).filter((e) => e.kind === "skip").map((e) => ({
    song: e.candidate, reason: e.reason ?? "",
    why: (WHY[e.why] ?? e.why) + (e.detail && e.why !== "no-date" && e.why !== "duplicate" ? ` (${e.detail})` : ""),
  }));

/** "17 considered, 12 picked, 5 left out (3 had no match, 2 did not fit the request)". */
export function countsLine(p: AiPlaylist): string {
  const s = p.stats;
  if (!s) return "";
  const rejected = s.rejected ?? 0;
  const left = s.skipped + rejected;
  const why = s.skipped && rejected
    ? ` (${s.skipped} had no match, ${rejected} did not fit the request)`
    : s.skipped ? " (no match)" : rejected ? " (did not fit the request)" : "";
  return `${s.picked + left} considered, ${s.picked} picked${left ? `, ${left} left out${why}` : ""}`;
}

/** "Song catalog and web search". */
export const lookedIn = (p: AiPlaylist): string =>
  cap(origins(p.basis, p.source).map((o) => ORIGIN_LABEL[o].toLowerCase()).join(" and "));

/** "Luna, balanced search, 38.4 s". */
export function madeWith(p: AiPlaylist): string {
  const from = origins(p.basis, p.source);
  const noAi = from.length > 0 && from.every((o) => o === "history") && p.source !== "taste";
  return [
    noAi ? "No AI" : p.model ? (TIER[p.model] ?? p.model) : "",
    !noAi && p.effort ? `${p.effort} search` : "",
    p.stats ? tookText(p.stats.seconds) : "",
  ].filter(Boolean).join(", ");
}

export interface TimeRow {
  step: string;
  ran: string;
  time: string;
}

type Ran = Omit<AiStageTiming, "seconds"> & { seconds?: number };

function ranOn(row: Ran): string {
  if (!row.model) return row.stage === "pick" || row.stage === "history" ? "No AI" : "";
  const tier = row.tier ? TIER[row.tier] : undefined;
  return [
    tier && !row.fellBack ? `${tier} (${row.model})` : row.model,
    tier && row.fellBack ? `as ${tier} was not available` : "",
    `${row.effort ?? "standard"} effort`,
    row.thinking ? `thinking ${row.thinking}` : "",
  ].filter(Boolean).join(", ");
}

/** What each step ran on and how long it took. The last row makes the times
 *  add up to the whole: saving, and the small steps between the others. */
export function timeRows(p: AiPlaylist): TimeRow[] {
  const measured = Array.isArray(p.timing);
  // Made before the steps were timed: its searches still know what they ran on.
  const rows: Ran[] = measured
    ? (p.timing as AiStageTiming[])
    : logOf(p).flatMap((e) =>
        e.kind === "search" && (e.model || e.effort)
          ? [{ stage: "search" as const, model: e.model ?? "", tier: e.tier, effort: e.effort, fellBack: e.fellBack, searches: e.searches }]
          : [],
      );
  if (!rows.length) return [];
  const total = p.stats?.seconds;
  const rest = measured && total !== undefined ? total - rows.reduce((sum, r) => sum + (r.seconds ?? 0), 0) : 0;
  return [
    ...rows.map((r) => ({
      step: (STAGE[r.stage] ?? r.stage) + (r.searches ? ` (${many(r.searches, "search", "searches")})` : "") + (r.failed ? ", which did not succeed" : ""),
      ran: ranOn(r),
      time: r.seconds === undefined ? "Not measured" : tookText(r.seconds),
    })),
    ...(rest >= 0.1 ? [{ step: "Everything else", ran: "No AI", time: tookText(rest) }] : []),
  ];
}
