/**
 * The song catalog on the dashboard: wording and small rules shared by the
 * 👍 / 👎 buttons (TrackFeedback.tsx) and the growth panel
 * (CatalogGrowth.tsx). Pure — no Firestore here.
 */

import type { CatalogStatus, GrowKeyword, TrackVerdict } from "../types";

export const KEYWORD_MIN = 2;
export const KEYWORD_MAX = 60;

/**
 * A keyword as it will be saved, or the reason it cannot be. The same rule
 * firestore.rules and the bot apply (a short name, never a link) — checked
 * here only so the person is told why before anything is sent.
 */
export function checkKeyword(
  typed: string,
  existing: readonly string[] = [],
): { keyword: string } | { error: string } {
  const keyword = typed.trim().replace(/\s+/g, " ");
  if (keyword.length < KEYWORD_MIN) {
    return { error: `Enter a keyword of at least ${KEYWORD_MIN} characters.` };
  }
  if (keyword.length > KEYWORD_MAX) {
    return { error: `Shorten the keyword to ${KEYWORD_MAX} characters or fewer.` };
  }
  if (keyword.includes("://") || /^www\./i.test(keyword)) {
    return { error: "Enter a keyword as a name, such as an artist or a genre — not a link." };
  }
  if (existing.some((k) => k.trim().toLowerCase() === keyword.toLowerCase())) {
    return { error: `The keyword “${keyword}” is already on the list.` };
  }
  return { keyword };
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

/** "in 3 days", "2 hours ago", "soon", "just now". Both in epoch seconds. */
export function relativeTime(at: number, now: number): string {
  const delta = at - now;
  const size = Math.abs(delta);
  if (size < 90) return delta >= 0 ? "soon" : "just now";
  const [n, unit] =
    size < 3570
      ? [Math.round(size / 60), "minute"]
      : size < 129_600
        ? [Math.round(size / 3600), "hour"]
        : [Math.round(size / 86_400), "day"];
  const amount = plural(n, unit);
  return delta >= 0 ? `in ${amount}` : `${amount} ago`;
}

/**
 * When something that has happened happened. Never "soon": this page's idea
 * of now is up to a minute old, and the bot's clock is not this browser's, so
 * the time can lie a little ahead.
 */
export function sinceTime(at: number, now: number): string {
  return at > now - 90 ? "just now" : relativeTime(at, now);
}

/** "every 7 days", "every 36 hours". */
export function everyText(hours: number): string {
  return hours % 24 === 0 ? `every ${plural(hours / 24, "day")}` : `every ${plural(hours, "hour")}`;
}

/** One line on where a keyword stands, from what the bot wrote onto it. */
export function keywordStatusText(
  keyword: Pick<GrowKeyword, "status" | "lastRunAt" | "lastAdded" | "nextRunAt">,
  now: number,
  perServerLimit = 10,
): string {
  const { status, lastRunAt = 0, lastAdded = 0, nextRunAt = 0 } = keyword;
  switch (status) {
    case undefined:
      return "Waiting for the bot to see it";
    case "invalid":
      return "Not a usable keyword — remove it";
    case "over-limit":
      return `Not searched — over this server's limit of ${perServerLimit} keywords`;
    case "off":
      return "Saved, but keyword searches are switched off on this bot";
    case "failed":
      return `The last search failed — trying again ${relativeTime(nextRunAt, now)}`;
    case "scheduled":
      return (
        `Searched ${sinceTime(lastRunAt, now)} · ${plural(lastAdded, "new song")}` +
        ` · next search ${relativeTime(nextRunAt, now)}`
      );
    case "queued":
      return lastRunAt > 0
        ? `Due for its next search · ${plural(lastAdded, "new song")} last time`
        : "Queued for its first search";
    default:
      return "";
  }
}

/** "1,204 songs · 980 ready to play · 37 added this week". */
export function catalogSummary(status: CatalogStatus): string {
  return [
    plural(status.songs, "song"),
    `${status.playable.toLocaleString("en-US")} ready to play`,
    `${status.addedLately.toLocaleString("en-US")} added this week`,
  ].join(" · ");
}

/** How the bot rations its searches, in a sentence. */
export function scheduleText(schedule: CatalogStatus["schedule"]): string {
  if (!schedule.keywordsEnabled) {
    return "Keyword searches are switched off on this bot, so keywords are saved but not searched.";
  }
  const left = Math.max(0, schedule.dailySearches - schedule.searchesToday);
  return (
    `Each keyword is searched ${everyText(schedule.intervalHours)}. The bot makes at most ` +
    `${plural(schedule.dailySearches, "search", "searches")} a day across all keywords ` +
    `(${left} left today), so a new keyword can take a day or more to be searched.`
  );
}

// ── which votes this browser already placed ─────────────────────────────
// The bot counts a browser once per verdict per track whatever happens here;
// this only lets the buttons show what was already pressed after a reload.

const VOTES_KEY = "jacky:trackVotes";
const VOTES_KEPT = 200;

function readVotes(): string[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(VOTES_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

const voteKey = (url: string, verdict: TrackVerdict) => `${verdict} ${url}`;

export function votesFor(url: string): TrackVerdict[] {
  const placed = new Set(readVotes());
  return (["good", "wrong", "unfit"] as const).filter((v) => placed.has(voteKey(url, v)));
}

export function rememberVote(url: string, verdict: TrackVerdict): void {
  const key = voteKey(url, verdict);
  const votes = readVotes().filter((v) => v !== key);
  votes.push(key);
  try {
    localStorage.setItem(VOTES_KEY, JSON.stringify(votes.slice(-VOTES_KEPT)));
  } catch {
    // Storage full or blocked: the buttons simply forget on reload.
  }
}

export function forgetVote(url: string, verdict: TrackVerdict): void {
  const key = voteKey(url, verdict);
  try {
    localStorage.setItem(VOTES_KEY, JSON.stringify(readVotes().filter((v) => v !== key)));
  } catch {
    // As above.
  }
}
