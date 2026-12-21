import type { AiBuild, AiOrigin } from "../types";

// How long a finished build stays on screen, beyond the time its picks take
// to finish appearing one by one.
export const DONE_LINGER_MS = 8_000;
export const FAILED_LINGER_MS = 12_000;
// Extra time on screen when the finished bubble ends with the AI's note,
// which is a sentence or two to read rather than a tick to glance at.
export const NOTE_LINGER_MS = 9_000;
// A build that has said nothing for this long is not running any more — the
// bot restarted mid-build, say. Without this the indicator would sit there
// forever, since nothing is left to write "failed".
export const ACTIVE_STALE_MS = 3 * 60_000;
// One pick appears per this many ms, however fast the bot delivered them.
export const REVEAL_STEP_MS = 240;
// Candidates floating at once, and how many just-decided ones are kept in the
// DOM to play their pop.
export const FIELD_SIZE = 6;
export const POPPING = 3;

// What each origin is called everywhere it is shown — the live cloud, the
// playlist row and the build record — so the three never disagree.
export const ORIGIN_LABEL: Record<AiOrigin, string> = {
  web: "Web search",
  pool: "Earlier web search",
  history: "Play history",
  catalog: "Song catalog",
};

const ORIGIN_PHRASE: Record<AiOrigin, string> = {
  web: "a new web search",
  pool: "an earlier web search",
  history: "your play history",
  catalog: "the song catalog",
};

/**
 * Where a build's songs came from, from the `basis` the bot recorded. For a
 * playlist saved before `basis` existed, only what its source guarantees is
 * claimed: a history playlist came from history; nothing is asserted about
 * whether a topic playlist searched the web or reused earlier results.
 */
export function origins(basis: unknown, source?: string): AiOrigin[] {
  if (Array.isArray(basis)) {
    return basis.filter(
      (b): b is AiOrigin => typeof b === "string" && Object.hasOwn(ORIGIN_LABEL, b),
    );
  }
  return source === "history_top" || source === "history_recent" ? ["history"] : [];
}

function originPhrase(basis: AiOrigin[]): string {
  const parts = basis.map((b) => ORIGIN_PHRASE[b]);
  return parts.length ? ` from ${parts.join(" and ")}` : "";
}

export const isFinished = (b: AiBuild) => b.status === "done" || b.status === "failed";

// One step of the "typing" that reveals the model's words, and how many
// steps a newly arrived piece of text is spread over.
export const TYPE_TICK_MS = 30;
export const TYPE_TICKS = 30;

/** The model's words so far, or "" — nothing else is ever shown as them. */
export function thoughtText(build: AiBuild): string {
  return typeof build.thinking === "string" ? build.thinking.trim() : "";
}

/** The newest web search the model has finished, or "". */
export function latestQuery(build: AiBuild): string {
  const queries = Array.isArray(build.queries) ? build.queries : [];
  const last = queries[queries.length - 1];
  return typeof last === "string" ? last : "";
}

/**
 * How many characters of `target` are already on screen, given the text
 * `typed` so far. Usually `typed` is simply the start of `target`. But the
 * bot sends only the newest end of a long text, so the start falls away:
 * then the end of what was typed is found again further up `target`. When
 * it cannot be found the text was rewritten, and all of it counts as shown.
 */
export function typedSoFar(typed: string, target: string): number {
  if (target.startsWith(typed)) return typed.length;
  const tail = typed.slice(-24);
  const at = tail ? target.lastIndexOf(tail) : -1;
  return at >= 0 ? at + tail.length : target.length;
}

export function updatedAtMs(build: AiBuild): number | null {
  const ts = build.updatedAt;
  if (ts && typeof ts === "object" && "toMillis" in ts) {
    return (ts as { toMillis: () => number }).toMillis();
  }
  // A server timestamp the client has not heard back about yet.
  return null;
}

/** Until when (epoch ms) a build last seen at `seenAt` should stay visible. */
export function visibleUntil(build: AiBuild, seenAt: number): number {
  if (build.status === "failed") return seenAt + FAILED_LINGER_MS;
  if (build.status === "done") {
    return (
      seenAt +
      (build.picked?.length ?? 0) * REVEAL_STEP_MS +
      DONE_LINGER_MS +
      (build.note ? NOTE_LINGER_MS : 0)
    );
  }
  return seenAt + ACTIVE_STALE_MS;
}

/**
 * The line read out to screen readers. Deliberately coarse: it changes when
 * the build moves to a new phase, never per song, so a 30-song build is a
 * handful of announcements rather than thirty.
 */
export function phaseSentence(build: AiBuild): string {
  const what = build.label || "playlist";
  switch (build.status) {
    case "searching":
      return build.topic
        ? `Searching the web for ${build.topic}.`
        : "Searching the web for songs.";
    case "picking":
      if (build.source === "history_top") return "Collecting your most played songs.";
      if (build.source === "history_recent") return "Collecting your recently played songs.";
      return `Picking songs for the ${what}${originPhrase(origins(build.basis))}.`;
    case "done": {
      const n = build.picked?.length ?? 0;
      const where = build.queued ? "added to the queue" : "saved";
      return `Playlist ${build.name || what} is ready: ${n} songs, ${where}.`;
    }
    case "failed":
      return `Could not create the ${what}: ${build.error || "something went wrong."}`;
    default:
      return `Creating the ${what}.`;
  }
}

/** The visible status line: the phase, plus what is being looked up now. */
export function statusLine(build: AiBuild, revealed: number): string {
  switch (build.status) {
    case "searching": {
      // Once the model has run a search, say which — it is the truer line.
      const query = latestQuery(build);
      if (query) return `Reading results for “${query}”…`;
      return build.topic ? `Searching the web for “${build.topic}”…` : "Searching the web…";
    }
    case "picking": {
      const now = build.considering?.[0];
      if (now?.title) return `Checking “${now.title}” on YouTube…`;
      if (build.source === "history_top") return "Collecting your most played…";
      if (build.source === "history_recent") return "Collecting your recently played…";
      return "Choosing songs…";
    }
    case "done":
      // Still dealing the picks out: say so rather than announcing the end
      // while songs are visibly arriving.
      if (revealed < (build.picked?.length ?? 0)) return "Adding songs…";
      return build.queued
        ? `Saved as “${build.name}” — added to the queue`
        : `Saved as “${build.name}”`;
    case "failed":
      return `Couldn't finish: ${build.error || "something went wrong."}`;
    default:
      return "Getting started…";
  }
}

export interface FieldBubble {
  key: string;
  title: string;
  artist: string;
  slot: number;
  state: "floating" | "considering" | "popped";
}

/**
 * Which candidates float in the cloud right now.
 *
 * `candidates` arrives in the order the bot considers them, so the first
 * `decided` of them (picked or skipped so far) have had their turn. Those
 * leave; the next few float; the ones the bot says it is looking up at this
 * moment are marked. A candidate keeps its slot for as long as it is shown,
 * so bubbles do not jump about as the window slides.
 */
export function fieldBubbles(build: AiBuild, decided: number): FieldBubble[] {
  const candidates = build.candidates ?? [];
  const done = Math.max(0, Math.min(decided, candidates.length));
  const considering = new Set(
    (build.considering ?? []).map((c) => `${c.title}\u0000${c.artist}`),
  );
  const out: FieldBubble[] = [];
  for (let i = Math.max(0, done - POPPING); i < Math.min(candidates.length, done + FIELD_SIZE); i++) {
    const c = candidates[i];
    const id = `${c.title}\u0000${c.artist}`;
    out.push({
      key: `${i}:${id}`,
      title: c.title,
      artist: c.artist,
      slot: i % FIELD_SIZE,
      state: i < done ? "popped" : considering.has(id) ? "considering" : "floating",
    });
  }
  return out;
}
