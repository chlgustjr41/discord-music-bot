/**
 * The dashboard's members-only sections (song catalog, command history, log):
 * signing in with Discord, and asking the bot for what they show.
 *
 * Sign-in is the bot's own (services/bot .../api/auth_routes.py): it opens
 * Discord in a window, and this page asks the bot until that is done. What it
 * gets is a token that opens these sections and nothing else. It ends after
 * thirty days, on signing out, or with j!unlink in Discord. One sign-in opens
 * all of them; it has nothing to do with the Google account in the header.
 */

import { useSyncExternalStore } from "react";
import type { CatalogTrack, CommandHistoryEntry, TrackOpinion, TrackVerdict } from "../types";
import { parseTracks } from "./catalogTracks";
import { parsePlaces, parseRegions, parseSuggested, type MapRegion, type SongPlace } from "./songMap";

export interface MemberLogin {
  token: string;
  /** The Discord name, to show who is signed in. */
  name: string;
}

/** The bot's address and who is asking: what every request below needs. */
export interface MemberAccess {
  url: string;
  serverId: string;
  token: string;
}

export type MemberProblem = "signed-out" | "not-a-member" | "busy" | "unreachable";

export const PROBLEMS: Record<MemberProblem, string> = {
  "signed-out": "Your Discord sign-in has ended.",
  "not-a-member":
    "This Discord account is not in this server. If it is the wrong account, sign out and sign in with another.",
  busy: "Too many requests. Trying again in a moment.",
  unreachable: "The bot could not be reached. Trying again shortly.",
};

// ── who is signed in ─────────────────────────────────────────────────────

const LOGIN_KEY = "jacky:discordLogin";
const TOKEN = /^[0-9a-f]{64}$/;

interface LoginState {
  login: MemberLogin | null;
  /** Why nobody is signed in any more, when there is something to say. */
  notice: string;
}

function read(): MemberLogin | null {
  try {
    const saved = JSON.parse(localStorage.getItem(LOGIN_KEY) ?? "null");
    if (TOKEN.test(saved?.token)) return { token: saved.token, name: String(saved.name ?? "") };
  } catch {
    // Storage blocked, or not ours: signed out.
  }
  return null;
}

let current: LoginState = { login: read(), notice: "" };
const watching = new Set<() => void>();

function set(login: MemberLogin | null, notice: string): void {
  current = { login, notice };
  try {
    if (login) localStorage.setItem(LOGIN_KEY, JSON.stringify(login));
    else localStorage.removeItem(LOGIN_KEY);
  } catch {
    // Signed in until the page is closed, then.
  }
  watching.forEach((tell) => tell());
}

function subscribe(tell: () => void): () => void {
  watching.add(tell);
  return () => watching.delete(tell);
}

export function useMemberLogin(): LoginState {
  return useSyncExternalStore(subscribe, () => current);
}

export function setMemberLogin(login: MemberLogin): void {
  set(login, "");
}

/** Sign out here and at the bot. */
export function signOutMember(url: string): void {
  const token = current.login?.token;
  set(null, "Signed out.");
  if (!token) return;
  fetch(`${url}/sign-out`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}` },
  }).catch(() => {
    // It expires by itself.
  });
}

// ── asking the bot ───────────────────────────────────────────────────────

/**
 * The bot's address, from a field only the bot can write — accepted only if
 * it is what the bot would publish, because a sign-in token is sent there.
 */
export function safeMembersUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  try {
    const parsed = new URL(url);
    const local = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
    if (parsed.protocol !== "https:" && !(local && parsed.protocol === "http:")) return null;
    if (parsed.pathname !== "/control/members" || parsed.search || parsed.hash) return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

type Answer = { body: Record<string, unknown> } | { problem: MemberProblem };

async function ask(
  { url, serverId, token }: MemberAccess,
  path: string,
  options: { signal?: AbortSignal; query?: Record<string, string>; send?: unknown } = {},
): Promise<Answer> {
  const query = new URLSearchParams({ guildId: serverId, ...options.query });
  const timeout = AbortSignal.timeout(30_000);
  try {
    const response = await fetch(`${url}/${path}?${query}`, {
      method: options.send === undefined ? "GET" : "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        ...(options.send === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: options.send === undefined ? undefined : JSON.stringify(options.send),
      signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
    });
    if (response.status === 401) {
      // Ended elsewhere, or expired: every section asks for a sign-in again.
      if (current.login?.token === token) {
        set(null, "Your Discord sign-in has ended. Sign in again.");
      }
      return { problem: "signed-out" };
    }
    if (response.status === 403) return { problem: "not-a-member" };
    if (response.status === 429) return { problem: "busy" };
    if (!response.ok) return { problem: "unreachable" };
    const body: unknown = await response.json();
    return typeof body === "object" && body !== null
      ? { body: body as Record<string, unknown> }
      : { problem: "unreachable" };
  } catch {
    return { problem: "unreachable" };
  }
}

export type CatalogAnswer =
  | { tag: string; total: number; tracks: CatalogTrack[] }
  | { unchanged: true }
  | { problem: MemberProblem };

/** The catalog's songs. `known` is the tag of the list already held. */
export async function fetchCatalog(
  access: MemberAccess, known: string, signal: AbortSignal,
): Promise<CatalogAnswer> {
  const answer = await ask(access, "catalog", { signal, query: known ? { known } : {} });
  if ("problem" in answer) return answer;
  const { body } = answer;
  if (body.unchanged === true) return { unchanged: true };
  if (!Array.isArray(body.tracks)) return { problem: "unreachable" };
  const tracks = parseTracks(body.tracks);
  return {
    tag: String(body.tag ?? ""),
    total: typeof body.total === "number" ? body.total : tracks.length,
    tracks,
  };
}

export interface PublishedMap {
  regions: MapRegion[];
  places: SongPlace[];
}

export type MapAnswer =
  | { tag: string; map: PublishedMap }
  | { unchanged: true }
  | { problem: MemberProblem };

/** The map of the catalog's songs; it has no places until there is one. */
export async function fetchSongMap(
  access: MemberAccess, known: string, signal: AbortSignal,
): Promise<MapAnswer> {
  const answer = await ask(access, "map", { signal, query: known ? { known } : {} });
  if ("problem" in answer) return answer;
  const { body } = answer;
  if (body.unchanged === true) return { unchanged: true };
  if (!Array.isArray(body.places)) return { problem: "unreachable" };
  return {
    tag: String(body.tag ?? ""),
    map: { regions: parseRegions(body.regions), places: parsePlaces(body.places) },
  };
}

export interface SuggestedList {
  /** When the list was made, in seconds: which list it is. 0 for none. */
  made: number;
  songs: ReturnType<typeof parseSuggested>;
  /** This bot can be asked for other songs (renewSuggestions). */
  renews: boolean;
}
type Listed = { list: SuggestedList } | { problem: MemberProblem };

function parseList({ made, songs, renews }: Record<string, unknown>): Listed {
  if (typeof made !== "number" || !Array.isArray(songs)) return { problem: "unreachable" };
  return { list: { made, songs: parseSuggested(songs), renews: renews === true } };
}

/** The songs suggested to this server: the same ones to everybody. */
export async function fetchSuggestions(access: MemberAccess, signal: AbortSignal): Promise<Listed> {
  const answer = await ask(access, "suggestions", { signal });
  return "problem" in answer ? answer : parseList(answer.body);
}

/** Other songs in place of the list `made` then, for everybody. The same list
 *  comes back when there are none. */
export async function renewSuggestions(access: MemberAccess, made: number): Promise<Listed> {
  const answer = await ask(access, "suggestions/renew", { send: { made } });
  return "problem" in answer ? answer : parseList(answer.body);
}

/** Somebody looked at these songs of the list `made` then. Whether that
 *  arrived. */
export async function sawSuggestions(access: MemberAccess, made: number, songs: number[]): Promise<boolean> {
  return !("problem" in (await ask(access, "suggestions/seen", { send: { made, songs } })));
}

/** The newest commands of this server. */
export async function fetchCommands(
  access: MemberAccess, signal: AbortSignal,
): Promise<{ commands: CommandHistoryEntry[] } | { problem: MemberProblem }> {
  const answer = await ask(access, "commands", { signal });
  if ("problem" in answer) return answer;
  const rows = answer.body.commands;
  if (!Array.isArray(rows)) return { problem: "unreachable" };
  return { commands: rows.filter((r) => typeof r?.id === "string") as CommandHistoryEntry[] };
}

/** Delete these commands, or every one. Answers with what went wrong. */
export async function deleteCommands(
  access: MemberAccess, which: string[] | "all",
): Promise<MemberProblem | null> {
  const answer = await ask(access, "commands/delete", {
    send: which === "all" ? { all: true } : { ids: which },
  });
  return "problem" in answer ? answer.problem : null;
}

// ── ratings: each person's own ───────────────────────────────────────────

export const NO_OPINION: TrackOpinion = { value: 0, wrong: false, unfit: false };

const RATING_PROBLEMS: Record<MemberProblem, string> = {
  ...PROBLEMS,
  "signed-out": "Your Discord sign-in has ended. Press again to sign in.",
  busy: "Too many requests. Wait a moment and try again.",
  unreachable: "That could not be sent. Check your connection and try again.",
};

function parseOpinion(raw: unknown): TrackOpinion | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { value, wrong, unfit } = raw as Record<string, unknown>;
  return {
    value: value === 1 || value === -1 ? value : 0,
    wrong: wrong === true,
    unfit: unfit === true,
  };
}

/** What this person said about a track ("" = none), and — by `ratingKey` —
 *  about this server's AI playlists. */
export async function fetchRatings(
  access: MemberAccess, trackUrl: string, signal: AbortSignal,
): Promise<{ track: TrackOpinion; playlists: Record<string, number> } | { problem: MemberProblem }> {
  const answer = await ask(access, "ratings", { signal, query: trackUrl ? { url: trackUrl } : {} });
  if ("problem" in answer) return answer;
  const { track, playlists } = answer.body;
  return {
    track: parseOpinion(track) ?? NO_OPINION,
    playlists: Object.fromEntries(
      Object.entries(typeof playlists === "object" && playlists !== null ? playlists : {}).filter(
        ([, value]) => value === 1 || value === -1,
      ),
    ),
  };
}

/** Give (`on`) or take back one answer about the playing track. `track` is
 *  what they have now said about it, null when it was not placed. */
export async function rateTrack(
  access: MemberAccess, url: string, verdict: TrackVerdict, on: boolean,
): Promise<{ track: TrackOpinion | null; text: string }> {
  const answer = await ask(access, "ratings/track", { send: { url, verdict, on } });
  if ("problem" in answer) return { track: null, text: RATING_PROBLEMS[answer.problem] };
  return { track: parseOpinion(answer.body.track), text: String(answer.body.text ?? "") };
}

/** Say whether an AI playlist answers its request: 1, -1, or 0 to take back. */
export async function ratePlaylist(
  access: MemberAccess, name: string, value: number,
): Promise<{ playlist: { key: string; value: number } | null; text: string }> {
  const answer = await ask(access, "ratings/playlist", { send: { name, value } });
  if ("problem" in answer) return { playlist: null, text: RATING_PROBLEMS[answer.problem] };
  const placed = answer.body.playlist as { key?: unknown } | null | undefined;
  return {
    playlist: typeof placed?.key === "string" ? { key: placed.key, value } : null,
    text: String(answer.body.text ?? ""),
  };
}

/** Whether this person may look, for a section with nothing to fetch. */
export async function checkMember(
  access: MemberAccess, signal: AbortSignal,
): Promise<MemberProblem | null> {
  const answer = await ask(access, "check", { signal });
  return "problem" in answer ? answer.problem : null;
}

// ── signing in ───────────────────────────────────────────────────────────

const POLL_MS = 2_000;
const GIVE_UP_MS = 5 * 60_000;

const REFUSALS: Record<string, string> = {
  "not-a-member": "That Discord account is not in any server this bot serves.",
  "device-mismatch": "Discord answered from another network. Try again without switching networks.",
  "unknown-state": "The sign-in took too long. Try again.",
  "rate-limited": "Too many sign-ins. Wait a minute and try again.",
  busy: "Too many people are signing in. Try again in a few minutes.",
};
const FAILED = "Couldn’t sign in. Check your connection and try again.";

/**
 * Sign in with Discord in a new window. Call it from a click, or the browser
 * blocks the window. Never throws; when `signal` aborts, the window is closed
 * and the result is not to be used.
 *
 * It does not watch for the window being closed: Discord's pages cut their
 * tie to this one, which looks exactly like that. Hence the Cancel button.
 */
export async function signInMember(
  url: string, signal: AbortSignal,
): Promise<MemberLogin | { error: string }> {
  // Before the first await: only then does it count as the person's click.
  const popup = window.open("", "_blank", "popup,width=500,height=800");
  if (!popup) return { error: "The browser blocked the Discord window. Allow pop-ups and try again." };
  const fail = (code?: unknown) => {
    popup.close();
    return { error: REFUSALS[String(code)] ?? FAILED };
  };
  signal.addEventListener("abort", () => popup.close(), { once: true });
  try {
    popup.opener = null;
    const started = await fetch(new URL("/control/auth/start", url), { method: "POST", signal });
    const start = await started.json();
    if (!started.ok) return fail(start?.error);
    const authorize = new URL(start.authorizeUrl);
    if (authorize.origin !== "https://discord.com") return fail();
    popup.location.href = authorize.href;

    const poll = new URL("/control/auth/poll", url);
    poll.searchParams.set("state", String(start.state));
    const deadline = Date.now() + GIVE_UP_MS;
    while (!signal.aborted && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      if (signal.aborted) break;
      let response: Response;
      try {
        response = await fetch(poll, { signal });
      } catch {
        continue; // One lost request is not a failed sign-in.
      }
      if (response.status === 202) continue;
      const body = await response.json();
      if (!response.ok) return fail(body?.error);
      if (!TOKEN.test(body?.token)) return fail();
      popup.close();
      return { token: body.token, name: String(body.discordUserName ?? "") };
    }
    return fail("unknown-state");
  } catch {
    return fail();
  }
}
